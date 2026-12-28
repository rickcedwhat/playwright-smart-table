import { limitWorkflowOutput } from './workflow-output.js';
import { SessionManager } from './sessions.js';
import { probeResultSchema, type Proposal, type WorkflowBudget } from './workflow-contracts.js';
import { assertProposalState } from './state.js';
import { snapshot, checkControl } from './navigation.js';
import { InspectorError, createEvidence } from './contracts.js';

export async function probePagination(sessions: SessionManager, id: string, proposal: Proposal, budget: WorkflowBudget, signal: AbortSignal) {
    let navigationPending = false;
    return sessions.run(id, budget.timeoutMs, signal, async (page, session, remaining) => {
        await assertProposalState(page, id, proposal);
        if (proposal.virtualization) throw new InspectorError('UNSUPPORTED_STRUCTURE', 'Use probe_virtualization for an explicit scroll proposal.');
        const start = await snapshot(page, proposal);
        const rowState = (value: typeof start) => JSON.stringify([value.ids, value.values]);
        const startingRows = rowState(start);
        let end = start, actions = 0;
        const records = start.ids.map((id, index) => ({ id, values: start.values[index] }));
        let termination: 'single-page' | 'terminal-control' | 'action-budget' | 'page-budget' | 'row-budget' | 'ineffective-control' | 'cycle' = 'single-page';
        let pages = 1;
        let restoration: 'restored' | 'failed' | 'not-attempted' = 'not-attempted';
        const seen = new Set([JSON.stringify(start.ids)]);
        if (proposal.pagination) {
            while (true) {
                const next = await checkControl(page, proposal.pagination.next, 'next');
                if (await next.isDisabled()) { termination = 'terminal-control'; break; }
                if (actions >= budget.maxActions) { termination = 'action-budget'; break; }
                if (pages >= budget.maxPages) { termination = 'page-budget'; break; }
                if (records.length >= budget.maxRows) { termination = 'row-budget'; break; }
                const before = rowState(end);
                actions++;
                navigationPending = true;
                await next.click({ timeout: remaining() });
                const waitEnd = Date.now() + Math.min(1000, remaining());
                do {
                    end = await snapshot(page, proposal);
                    if (rowState(end) !== before) break;
                    await page.waitForTimeout(Math.min(25, remaining()));
                } while (Date.now() < waitEnd);
                if (rowState(end) === before) { termination = 'ineffective-control'; break; }
                const key = JSON.stringify(end.ids);
                if (seen.has(key) || end.ids.some(id => records.some(row => row.id === id))) { termination = 'cycle'; break; }
                seen.add(key); pages++;
                records.push(...end.ids.map((id, i) => ({ id, values: end.values[i] })));
            }
            // A canonicalized URL may invalidate the proposal, but must never cause an extra Previous click.
            while (rowState(end) !== startingRows && actions < budget.maxActions) {
                const previous = await checkControl(page, proposal.pagination.previous, 'previous');
                if (await previous.isDisabled()) break;
                const before = rowState(end);
                actions++;
                const beforeUrl = end.url;
                await previous.click({ timeout: remaining() });
                const deadline = Date.now() + Math.min(1000, remaining());
                do {
                    end = await snapshot(page, proposal);
                    if (rowState(end) !== before) break;
                    await page.waitForTimeout(Math.min(25, remaining()));
                } while (Date.now() < deadline);
                // Let delayed rows settle first. Adjacent pages can share rows even when Previous moved.
                if (rowState(end) === before && end.url === beforeUrl) break;
            }
            restoration = rowState(end) === startingRows && end.url === start.url ? 'restored' : 'failed';
        }
        navigationPending = restoration === 'failed';
        if (records.length > budget.maxRows) { records.length = budget.maxRows; termination = 'row-budget'; }
        const evidence = createEvidence(session, page.url());
        const result = probeResultSchema.parse({ status: ['single-page', 'terminal-control'].includes(termination) ? restoration === 'failed' ? 'partial' : 'tested' : termination === 'ineffective-control' || termination === 'cycle' ? 'failed' : 'partial',
            session: { ...session, url: page.url() }, evidenceId: evidence.id, evidence, records,
            traversal: { start, end, actions, pages, rewind: 'not-needed', restoration, termination }, fullDatasetVerified: false,
            limitations: ['Forward scan starts at the current page; no first-page claim.', 'Restoration consumes the same action/time budget. No config was executed.', 'A disabled control and sampled IDs do not establish dataset completeness.'] });
        limitWorkflowOutput(result, budget.maxOutputBytes);
        return result;
    }).catch(async error => {
        // Close outside run so aborting the session does not mask the original failure as cancellation.
        if (navigationPending && !(error instanceof InspectorError && ['CANCELLED', 'TIME_BUDGET'].includes(error.code))) {
            await sessions.close(id);
            const detail = error instanceof Error ? error.message : String(error);
            throw new InspectorError('PROBE_FAILED', `Pagination failed after navigation. Session invalidated, open a new session. ${detail}`);
        }
        throw error;
    });
}
