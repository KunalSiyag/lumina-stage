import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';

interface WorkflowStep {
  name?: string;
  run?: string;
  uses?: string;
  with?: Record<string, unknown>;
}

interface WorkflowJob {
  steps?: WorkflowStep[];
  needs?: string | string[];
}

interface PagesWorkflow extends Record<string, unknown> {
  on?: Record<string, unknown>;
  permissions?: Record<string, string>;
  jobs?: Record<string, WorkflowJob>;
}

const workflowText = readFileSync(
  new URL('../../../.github/workflows/pages.yml', import.meta.url),
  'utf8',
);
const workflow = parse(workflowText) as PagesWorkflow;

// YAML 1.1 parsers read the trigger key as boolean true; the `yaml` package keeps it
// the string 'on'. Accept both so this asserts the file, not one parser's quirk.
const triggers = (workflow.on ?? workflow['true']) as Record<string, unknown> | undefined;

const allSteps = Object.values(workflow.jobs ?? {}).flatMap((job) => job.steps ?? []);
const runCommands = allSteps
  .filter((step) => typeof step.run === 'string')
  .map((step) => step.run as string);
const actionSteps = allSteps
  .filter((step) => typeof step.uses === 'string')
  .map((step) => step.uses as string);
const buildRunCommands = (workflow.jobs?.build?.steps ?? [])
  .filter((step) => typeof step.run === 'string')
  .map((step) => step.run as string);

describe('Pages deploy workflow (.github/workflows/pages.yml)', () => {
  it('triggers on pushes to main and manual dispatch', () => {
    expect(triggers).toBeDefined();
    expect(triggers?.push).toEqual({ branches: ['main'] });
    expect(triggers).toHaveProperty('workflow_dispatch');
  });

  it('grants only the three permissions Pages needs', () => {
    expect(workflow.permissions).toEqual({
      contents: 'read',
      pages: 'write',
      'id-token': 'write',
    });
  });

  it('installs from the lockfile and then runs the production build', () => {
    expect(runCommands).toContain('npm ci');
    expect(runCommands).toContain('npm run build');
    expect(buildRunCommands.indexOf('npm ci')).toBeLessThan(
      buildRunCommands.indexOf('npm run build'),
    );
  });

  it('configures Pages and uploads dist/ as the Pages artifact', () => {
    expect(actionSteps.some((uses) => uses.startsWith('actions/configure-pages'))).toBe(true);
    const upload = allSteps.find((step) => step.uses?.startsWith('actions/upload-pages-artifact'));
    expect(upload?.with).toMatchObject({ path: 'dist' });
  });

  it('deploys the uploaded artifact with the official deploy action after the build job', () => {
    const deploy = workflow.jobs?.deploy;
    expect([deploy?.needs ?? []].flat()).toContain('build');
    expect((deploy?.steps ?? []).some((step) => step.uses?.startsWith('actions/deploy-pages'))).toBe(
      true,
    );
  });

  it('uses only official actions', () => {
    expect(actionSteps.length).toBeGreaterThan(0);
    expect(actionSteps.every((uses) => uses.startsWith('actions/'))).toBe(true);
  });

  it('requires no Gemini secret and runs no media-generation command', () => {
    expect(workflowText).not.toContain('GEMINI');
    expect(workflowText).not.toMatch(/\bsecrets\./);
    expect(runCommands.join('\n')).not.toMatch(/generate|reel/);
  });
});
