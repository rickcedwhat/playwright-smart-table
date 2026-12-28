import { InspectorError, successResult } from './contracts.js';
import type { ValidationResult } from './workflow-contracts.js';

type WorkflowOutput = Pick<ValidationResult, 'status' | 'traversal' | 'records' | 'limitations'>;

/** Trim only whole records. A smaller response must never turn a failure into a partial success. */
export function limitWorkflowOutput(result: WorkflowOutput, maxBytes: number) {
    const fits = () => Buffer.byteLength(JSON.stringify(successResult(result))) <= maxBytes;
    if (fits()) return;
    if (result.status === 'failed') {
        result.limitations.push('Records truncated to fit the output budget.');
    } else {
        result.status = 'partial';
        result.traversal.termination = 'output-budget';
    }
    while (result.records.length) {
        result.records.pop();
        if (fits()) return;
    }
    throw new InspectorError('OUTPUT_BUDGET', 'Workflow metadata exceeds output budget.');
}
