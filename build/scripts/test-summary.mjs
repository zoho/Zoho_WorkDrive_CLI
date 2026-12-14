export function createSummaryRunner() {
  const steps = [];
  const statusOrder = ['PASS', 'FAIL', 'SKIP', 'NOT_RUN', 'STALE_PROFILE_SCOPES'];
  const statusLabels = {
    PASS: 'Passed commands',
    FAIL: 'Failed commands',
    SKIP: 'Skipped commands',
    NOT_RUN: 'Not-run commands',
    STALE_PROFILE_SCOPES: 'Stale-profile-scope findings'
  };

  function record(name, command, status, details) {
    steps.push({ name, command, status, details: details ?? '' });
  }

  function runStep(name, command, fn) {
    return runStepWithStatus(name, command, 'FAIL', fn);
  }

  function runStepWithStatus(name, command, failureStatus, fn) {
    try {
      const result = fn();
      record(name, command, 'PASS');
      return result;
    } catch (error) {
      record(name, command, failureStatus, error instanceof Error ? error.message : String(error));
      throw error;
    }
  }

  function mark(status, name, command, details) {
    record(name, command, status, details);
  }

  function printSummary(title) {
    process.stdout.write(`${renderSummary(title)}\n`);
  }

  function renderSummary(title) {
    const headers = ['STATUS', 'STEP', 'COMMAND', 'DETAILS'];
    const rows = steps.map((step) => [
      step.status,
      step.name,
      step.command,
      step.details
    ]);
    const totals = countStatuses();
    const totalsRow = [
      'TOTAL',
      `${steps.length} steps`,
      formatTotals(totals),
      ''
    ];

    const widths = headers.map((header, index) =>
      Math.max(
        header.length,
        totalsRow[index].length,
        ...rows.map((row) => row[index].length)
      )
    );

    const line = (values) => values.map((value, index) => value.padEnd(widths[index])).join('  ');
    const chunks = [];
    const push = (value = '') => chunks.push(value);

    push('');
    push(title);
    push(line(headers));
    push(line(widths.map((width) => '-'.repeat(width))));
    for (const row of rows) {
      push(line(row));
    }
    push(line(widths.map((width) => '-'.repeat(width))));
    push(line(totalsRow));
    chunks.push(...renderBreakdown());
    return chunks.join('\n');
  }

  function countStatuses() {
    return steps.reduce((counts, step) => {
      counts[step.status] = (counts[step.status] ?? 0) + 1;
      return counts;
    }, {});
  }

  function formatTotals(totals) {
    const orderedStatuses = [
      ...statusOrder.filter((status) => status in totals),
      ...Object.keys(totals)
        .filter((status) => !statusOrder.includes(status))
        .sort()
    ];

    return orderedStatuses.map((status) => `${status}=${totals[status]}`).join(' ');
  }

  function renderBreakdown() {
    const groups = [
      ...statusOrder.filter((status) => steps.some((step) => step.status === status)),
      ...Array.from(new Set(steps.map((step) => step.status)))
        .filter((status) => !statusOrder.includes(status))
        .sort()
    ];
    const chunks = [];

    for (const status of groups) {
      const matching = steps.filter((step) => step.status === status);
      if (matching.length === 0) {
        continue;
      }

      chunks.push('');
      chunks.push(`${statusLabels[status] ?? `${status} commands`} (${matching.length})`);
      for (const step of matching) {
        const detailSuffix = step.details ? ` :: ${step.details}` : '';
        chunks.push(`- ${step.name} :: ${step.command}${detailSuffix}`);
      }
    }

    return chunks;
  }

  function getSteps() {
    return steps.slice();
  }

  return {
    runStep,
    runStepWithStatus,
    mark,
    printSummary,
    renderSummary,
    getSteps
  };
}
