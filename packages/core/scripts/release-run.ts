import { z } from 'zod';

/** What `gh run list` and `gh run view` say about the release workflow. */
export const workflowRun = z.object({
  databaseId: z.number(),
  createdAt: z.coerce.date(),
});
export const runState = z.object({
  status: z.string(),
  conclusion: z.string().nullable(),
  jobs: z.array(
    z.object({ name: z.string(), status: z.string(), conclusion: z.string().nullable() }),
  ),
});
export type RunState = z.infer<typeof runState>;

/** GitHub cancels a job that got no machine. A job that failed by itself is never repeated. */
export const missingMachine = ({ jobs }: RunState, report: string) =>
  !jobs.some(({ conclusion }) => conclusion === 'failure') &&
  report.includes('was not acquired by Runner');
