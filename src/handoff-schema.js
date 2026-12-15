import { z } from 'zod';

const strList = z.array(z.string()).default([]);

// Raw zod shape: reused as the MCP save_handoff input schema.
export const handoffFields = {
  task: z
    .object({ title: z.string(), goal: z.string().optional(), acceptance: strList })
    .describe('The task being worked on'),
  completed: strList.describe('Concrete steps finished in this session'),
  in_progress: strList.describe('Work started but not finished'),
  next_action: z.string().describe('The single next concrete step, specific enough to start without re-reading the session'),
  known_issues: strList.describe('Failing tests, errors, open questions'),
  evidence: z.array(z.object({
    check: z.string(),
    status: z.enum(['verified', 'failed', 'unverified']),
    checked_at: z.string().optional(),
    reference: z.string().optional(),
    notes: z.string().optional(),
  })).optional().describe('Observed results with dates and references. Mark inconclusive checks unverified.'),
  tests: z
    .object({
      command: z.string().optional().describe('The exact test command, runnable from the repo root (e.g. "npm test"); avoid shell-specific setup such as $env: or export'),
      result: z.enum(['pass', 'fail', 'not_run']),
      notes: z.string().optional(),
    })
    .optional(),
  pending_checks: z
    .array(z.object({ check: z.string(), why: z.string().optional() }))
    .default([])
    .describe('Checks that still need to run before this work can be trusted (e.g. "refund path against the payment sandbox"), each with why it has not run. List them even when other tests pass'),
  decisions: z
    .array(z.object({ decision: z.string(), why: z.string().optional() }))
    .default([])
    .describe('New architecture or design decisions made this session'),
  constraints: z
    .array(z.object({ text: z.string(), paths: z.array(z.string()).optional() }))
    .default([])
    .describe('New user rules that must not be broken; paths are globs the rule protects'),
};
export const HandoffInput = z.object(handoffFields);
