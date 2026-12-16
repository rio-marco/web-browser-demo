import { AlertCircle, Check, Circle, Loader2 } from 'lucide-react';
import type { StepState } from '../types';

const iconFor = (status: StepState['status']) => {
  switch (status) {
    case 'completed':
      return <span className="inline-flex h-5 w-5 items-center justify-center rounded-full bg-green-100 text-green-700"><Check size={13} strokeWidth={2.5} /></span>;
    case 'running':
      return <span className="inline-flex h-5 w-5 items-center justify-center text-blue-600"><Loader2 size={18} className="animate-spin" /></span>;
    case 'failed':
      return <span className="inline-flex h-5 w-5 items-center justify-center rounded-full bg-red-100 text-red-600"><AlertCircle size={13} /></span>;
    case 'warning':
      return <span className="inline-flex h-5 w-5 items-center justify-center rounded-full bg-amber-100 text-amber-700"><AlertCircle size={13} /></span>;
    default:
      return <span className="inline-flex h-5 w-5 items-center justify-center text-gray-300"><Circle size={16} /></span>;
  }
};

const textClass = (status: StepState['status']) => {
  if (status === 'completed') return 'text-gray-800';
  if (status === 'running') return 'text-blue-700 font-medium';
  if (status === 'failed') return 'text-red-700';
  if (status === 'warning') return 'text-amber-800';
  return 'text-gray-400';
};

export function StepList({ steps }: { steps: StepState[] }) {
  return (
    <div className="space-y-3" aria-label="Preparation steps">
      {steps.map((step) => (
        <div key={step.id} className="flex items-start gap-3">
          <div className="mt-0.5">{iconFor(step.status)}</div>
          <div className="min-w-0">
            <div className={`text-[15px] leading-6 ${textClass(step.status)}`}>{step.label}</div>
            {step.message && (step.status === 'running' || step.status === 'failed' || step.status === 'warning') && (
              <div className={`mt-0.5 text-xs ${step.status === 'failed' ? 'text-red-600' : step.status === 'warning' ? 'text-amber-700' : 'text-blue-600'}`}>
                {step.message}
              </div>
            )}
          </div>
        </div>
      ))}
    </div>
  );
}
