import * as crypto from "node:crypto";

export function createNonce(): string {
  return crypto.randomBytes(16).toString("base64");
}

const SHARED_STYLES = `
  :root {
    --pad: 14px;
    --radius: 6px;
  }
  body {
    font-family: var(--vscode-font-family);
    font-size: var(--vscode-font-size);
    color: var(--vscode-foreground);
    background-color: var(--vscode-editor-background);
    margin: 0;
    padding: var(--pad);
    line-height: 1.45;
  }
  h1, h2, h3, h4 {
    margin: 0 0 8px 0;
    font-weight: 600;
  }
  .muted {
    color: var(--vscode-descriptionForeground);
  }
  .card {
    border: 1px solid var(--vscode-panel-border);
    background: var(--vscode-editorWidget-background);
    border-radius: var(--radius);
    padding: 12px;
    margin-bottom: 12px;
  }
  .row {
    display: flex;
    gap: 8px;
    flex-wrap: wrap;
    align-items: center;
  }
  .tabs {
    display: flex;
    gap: 6px;
    border-bottom: 1px solid var(--vscode-panel-border);
    padding-bottom: 8px;
    margin-bottom: 14px;
    flex-wrap: wrap;
  }
  button {
    background: var(--vscode-button-background);
    color: var(--vscode-button-foreground);
    border: none;
    border-radius: 4px;
    padding: 6px 12px;
    cursor: pointer;
    font-size: inherit;
  }
  button:hover {
    background: var(--vscode-button-hoverBackground);
  }
  button.secondary {
    background: var(--vscode-button-secondaryBackground);
    color: var(--vscode-button-secondaryForeground);
  }
  button.secondary:hover {
    background: var(--vscode-button-secondaryHoverBackground);
  }
  button.active-tab {
    outline: 2px solid var(--vscode-focusBorder);
  }
  button:disabled {
    opacity: 0.5;
    cursor: not-allowed;
  }
  input, textarea, select {
    background: var(--vscode-input-background);
    color: var(--vscode-input-foreground);
    border: 1px solid var(--vscode-input-border);
    border-radius: 4px;
    padding: 6px 8px;
    font-family: inherit;
    font-size: inherit;
    box-sizing: border-box;
  }
  textarea {
    width: 100%;
    min-height: 70px;
    resize: vertical;
  }
  .badge {
    display: inline-block;
    padding: 2px 8px;
    border-radius: 999px;
    font-size: 11px;
    font-weight: 600;
    border: 1px solid var(--vscode-panel-border);
    background: var(--vscode-badge-background);
    color: var(--vscode-badge-foreground);
  }
  .badge.warn {
    background: var(--vscode-inputValidation-warningBackground);
    border-color: var(--vscode-inputValidation-warningBorder);
  }
  .badge.error {
    background: var(--vscode-inputValidation-errorBackground);
    border-color: var(--vscode-inputValidation-errorBorder);
  }
  .banner {
    padding: 8px 12px;
    border-radius: 4px;
    margin-bottom: 12px;
    border: 1px solid var(--vscode-panel-border);
  }
  .banner.error {
    background: var(--vscode-inputValidation-errorBackground);
    border-color: var(--vscode-inputValidation-errorBorder);
  }
  .banner.warn {
    background: var(--vscode-inputValidation-warningBackground);
    border-color: var(--vscode-inputValidation-warningBorder);
  }
  pre, code {
    font-family: var(--vscode-editor-font-family);
    font-size: 12px;
  }
  pre {
    background: var(--vscode-textCodeBlock-background);
    padding: 8px;
    border-radius: 4px;
    overflow-x: auto;
    white-space: pre-wrap;
    word-break: break-word;
  }
  a.file-link {
    color: var(--vscode-textLink-foreground);
    cursor: pointer;
    text-decoration: underline;
  }
  ul {
    margin: 4px 0 8px 18px;
    padding: 0;
  }
`;

export function buildTaskDetailHtml(cspSource: string, nonce: string): string {
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${cspSource} 'nonce-${nonce}'; script-src 'nonce-${nonce}';" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Learning Assistant — Project & Task Detail</title>
  <style nonce="${nonce}">${SHARED_STYLES}</style>
</head>
<body>
  <div id="app">Loading...</div>
  <script nonce="${nonce}">
    const vscode = acquireVsCodeApi();
    let currentVm = null;

    function esc(str) {
      return String(str ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
    }

    function send(msg) {
      vscode.postMessage(msg);
    }

    window.addEventListener('message', (event) => {
      const msg = event.data;
      if (msg && msg.type === 'stateUpdate') {
        currentVm = msg.payload;
        render();
      }
    });

    function render() {
      const root = document.getElementById('app');
      const vm = currentVm;
      if (!vm) return;

      const banners = [];
      if (vm.busyMessage) {
        banners.push('<div class="banner"><strong>Working:</strong> ' + esc(vm.busyMessage) + '</div>');
      }
      if (vm.errorMessage) {
        banners.push('<div class="banner error"><strong>Notice:</strong> ' + esc(vm.errorMessage) + '</div>');
      }

      if (!vm.state) {
        root.innerHTML = banners.join('') + renderEmptyWorkspace(vm);
        bindEvents();
        return;
      }

      const st = vm.state;
      const tabs = [
        ['overview', 'Project & Plan'],
        ['task', 'Task Detail'],
        ['review', 'Submission & Review'],
        ['verification', 'Verification & Checkpoints'],
        ['regressions', 'Regressions (' + st.regressionEvents.length + ')']
      ];

      const tabsHtml = '<div class="tabs">' + tabs.map(([id, label]) =>
        '<button class="' + (vm.activeTab === id ? 'active-tab' : 'secondary') + '" data-tab="' + id + '">' + esc(label) + '</button>'
      ).join('') + '</div>';

      const header = '<div class="row" style="justify-content:space-between;margin-bottom:10px;">' +
        '<div><h2>' + esc(st.project.name) + '</h2><div class="muted">' + esc(st.project.goal) + '</div></div>' +
        '<div class="row"><span class="badge">' + esc(st.project.acceptancePolicy) + '</span>' +
        '<button class="secondary" id="btn-config-provider">' + (vm.providerConfigured ? esc(vm.providerSummary) : 'Configure AI Provider') + '</button>' +
        (vm.providerConfigured ? '<button class="secondary" id="btn-test-provider">Test Connection</button>' : '') +
        '</div></div>';

      let body = '';
      if (vm.activeTab === 'overview') body = renderOverview(vm);
      else if (vm.activeTab === 'task') body = renderTaskTab(vm);
      else if (vm.activeTab === 'review') body = renderReviewTab(vm);
      else if (vm.activeTab === 'verification') body = renderVerificationTab(vm);
      else if (vm.activeTab === 'regressions') body = renderRegressionsTab(vm);

      root.innerHTML = header + banners.join('') + tabsHtml + body;
      bindEvents();
    }

    function renderEmptyWorkspace(vm) {
      return '<div class="card"><h2>Learning AI Coding Assistant</h2>' +
        '<p class="muted">Storage: ' + esc(vm.storageDescription) + ' | AI: ' + esc(vm.providerSummary) + '</p>' +
        '<p>Describe your project goal to generate a structured milestone & task plan, or start immediately with a hand-authored sample plan.</p>' +
        '<div style="margin-bottom:8px;"><label><strong>Project Goal</strong></label><textarea id="init-goal" placeholder="e.g., Build a CLI task tracker in TypeScript with unit tests and JSON persistence"></textarea></div>' +
        '<div style="margin-bottom:10px;"><label><strong>Constraints (one per line, optional)</strong></label><textarea id="init-constraints" placeholder="No external runtime dependencies"></textarea></div>' +
        '<div class="row">' +
        '<button id="btn-create-plan">Generate AI Project Plan</button>' +
        '<button class="secondary" id="btn-sample-plan">Create Sample Task Plan (Offline)</button>' +
        '<button class="secondary" id="btn-config-provider">Configure AI Provider</button>' +
        '<button class="secondary" id="btn-test-provider">Test Connection</button>' +
        '</div></div>';
    }

    function renderOverview(vm) {
      const st = vm.state;
      const plan = st.plans.find(p => p.version === st.project.activePlanVersion) || st.plans[st.plans.length - 1];
      const completed = st.tasks.filter(t => t.status === 'completed').length;

      let html = '<div class="card">' +
        '<div class="row" style="justify-content:space-between;">' +
        '<h3>Plan v' + (plan ? plan.version : 1) + ' (' + (plan ? esc(plan.status) : 'none') + ') — ' + completed + '/' + st.tasks.length + ' completed</h3>' +
        '<div class="row">' +
        (plan && plan.status === 'draft' ? '<button id="btn-approve-plan">Approve Plan</button>' : '') +
        '<label class="muted">Acceptance policy:</label>' +
        '<select id="sel-policy"><option value="guided"' + (st.project.acceptancePolicy === 'guided' ? ' selected' : '') + '>Guided (Default)</option>' +
        '<option value="auto-advance"' + (st.project.acceptancePolicy === 'auto-advance' ? ' selected' : '') + '>Auto-advance</option></select>' +
        '</div></div>' +
        '<p>' + esc(plan ? plan.summary : st.project.summary || '') + '</p>' +
        '<div class="muted">Storage: ' + esc(vm.storageDescription) + '</div></div>';

      if (plan) {
        for (const m of plan.milestones) {
          const mTasks = m.taskIds.map(id => st.tasks.find(t => t.id === id)).filter(Boolean);
          html += '<div class="card"><h4>' + esc(m.title) + '</h4><p class="muted">' + esc(m.description) + '</p>';
          for (const t of mTasks) {
            html += '<div class="row" style="justify-content:space-between;padding:4px 0;border-top:1px solid var(--vscode-panel-border);">' +
              '<div><a class="file-link" data-select-task="' + esc(t.id) + '">' + esc(t.title) + '</a> <span class="badge">' + esc(t.status) + '</span></div>' +
              '<button class="secondary" data-select-task="' + esc(t.id) + '">Open</button></div>';
          }
          html += '</div>';
        }
      }

      html += '<div class="card"><h4>Regenerate or Update Plan</h4>' +
        '<p class="muted">Completed tasks are preserved when regenerating a plan.</p>' +
        '<textarea id="init-goal">' + esc(st.project.goal) + '</textarea>' +
        '<div style="margin-top:8px;"><button class="secondary" id="btn-create-plan">Generate Updated Plan Draft</button></div></div>';
      return html;
    }

    function renderTaskTab(vm) {
      const st = vm.state;
      const task = st.tasks.find(t => t.id === vm.selectedTaskId) ||
                   st.tasks.find(t => t.id === st.project.activeTaskId) ||
                   st.tasks[0];
      if (!task) return '<div class="card">No tasks available.</div>';

      const prereqs = task.prerequisites.map(id => {
        const p = st.tasks.find(x => x.id === id);
        return p ? p.title + ' (' + p.status + ')' : id;
      });

      const actions = [];
      if (task.status !== 'in_progress' && task.status !== 'completed') {
        actions.push('<button id="btn-start-task" data-task="' + esc(task.id) + '">Start Task</button>');
      }
      actions.push('<button class="secondary" id="btn-open-assistant" data-task="' + esc(task.id) + '">Ask AI / Hint</button>');
      if (task.status === 'in_progress' || task.status === 'needs_revision') {
        actions.push('<button id="btn-prep-preview" data-task="' + esc(task.id) + '">Submit Task for Review</button>');
      }
      if (task.status !== 'completed' && task.status !== 'blocked') {
        actions.push('<button class="secondary" id="btn-run-verify">Run Verification</button>');
        actions.push('<button class="secondary" id="btn-accept-task" data-task="' + esc(task.id) + '">Accept Task</button>');
        actions.push('<button class="secondary" id="btn-block-task" data-task="' + esc(task.id) + '">Mark Blocked</button>');
      }
      if (task.status === 'completed') {
        actions.push('<button class="secondary" id="btn-reopen-task" data-task="' + esc(task.id) + '">Reopen Task</button>');
      }

      return '<div class="card">' +
        '<div class="row" style="justify-content:space-between;"><h3>' + esc(task.title) + '</h3><span class="badge">' + esc(task.status) + '</span></div>' +
        (task.blockedReason ? '<div class="banner warn"><strong>Blocked:</strong> ' + esc(task.blockedReason) + '</div>' : '') +
        '<p>' + esc(task.description) + '</p>' +
        '<p><strong>Why it matters:</strong> ' + esc(task.rationale) + '</p>' +
        '<p><strong>Prerequisites:</strong> ' + esc(prereqs.join(', ') || 'None') + '</p>' +
        '<p><strong>Learning Objectives:</strong></p><ul>' + task.learningObjectives.map(o => '<li>' + esc(o) + '</li>').join('') + '</ul>' +
        '<p><strong>Acceptance Criteria:</strong></p><ul>' + task.acceptanceCriteria.map(c => '<li>[' + (c.required ? 'Required' : 'Optional') + '] ' + esc(c.description) + '</li>').join('') + '</ul>' +
        '<p><strong>Relevant Files:</strong> ' + (task.relevantFiles.length ? task.relevantFiles.map(f => '<a class="file-link" data-open-file="' + esc(f) + '">' + esc(f) + '</a>').join(', ') : '<span class="muted">None specified</span>') + '</p>' +
        '<div class="row" style="margin-top:10px;">' + actions.join('') + '</div>' +
        '</div>' +
        '<div class="card"><h4>Edit Task Details</h4>' +
        '<div style="margin-bottom:6px;"><label>Title</label><input id="edit-task-title" style="width:100%" value="' + esc(task.title) + '" /></div>' +
        '<div style="margin-bottom:6px;"><label>Description</label><textarea id="edit-task-desc">' + esc(task.description) + '</textarea></div>' +
        '<div style="margin-bottom:6px;"><label>Rationale</label><input id="edit-task-rationale" style="width:100%" value="' + esc(task.rationale) + '" /></div>' +
        '<button class="secondary" id="btn-save-task-edit" data-task="' + esc(task.id) + '">Save Task Edits</button>' +
        '</div>';
    }

    function renderReviewTab(vm) {
      const st = vm.state;
      const task = st.tasks.find(t => t.id === vm.selectedTaskId) ||
                   st.tasks.find(t => t.id === st.project.activeTaskId) ||
                   st.tasks[0];
      let html = '';

      if (task) {
        html += '<div class="row" style="margin-bottom:10px;"><strong>Task:</strong> ' + esc(task.title) +
          ' <button id="btn-prep-preview" data-task="' + esc(task.id) + '">Prepare / Refresh Submission Preview</button></div>';
      }

      if (vm.submissionPreview && task) {
        const p = vm.submissionPreview;
        html += '<div class="card"><h3>Submission Preview (' + (p.gitAvailable ? 'Git Diff' : 'File Set') + ')</h3>';
        for (const w of p.warnings) {
          html += '<div class="banner warn">' + esc(w) + '</div>';
        }
        html += '<div class="muted">Total bytes: ' + p.totalBytes + ' | Omitted: ' + p.omitted.length + '</div>';
        for (const f of p.files) {
          html += '<div style="margin-top:8px;padding-top:8px;border-top:1px solid var(--vscode-panel-border);">' +
            '<label><input type="checkbox" class="sub-file-cb" value="' + esc(f.relativePath) + '" ' + (f.included ? 'checked' : '') + ' /> ' +
            '<strong>' + esc(f.relativePath) + '</strong> (' + esc(f.changeType) + ', ' + f.byteSize + ' B)</label>' +
            (f.preExistingDirty ? ' <span class="badge warn">pre-existing dirty</span>' : '') +
            (f.truncated ? ' <span class="badge warn">truncated</span>' : '');
          for (const sf of f.secretFindings) {
            html += '<div class="muted" style="margin-left:18px;">' +
              '<label><input type="checkbox" class="unmask-cb" value="' + esc(sf.id) + '" /> Unmask ' + esc(sf.patternName) + ' at line ' + sf.line + ' (currently masked as ' + esc(sf.placeholder) + ')</label></div>';
          }
          html += '<pre>' + esc(f.contentOrDiff.slice(0, 3000)) + (f.contentOrDiff.length > 3000 ? '\n...[preview clipped in UI]' : '') + '</pre></div>';
        }
        if (p.omitted.length > 0) {
          html += '<div class="muted" style="margin-top:8px;"><strong>Omitted:</strong> ' +
            p.omitted.map(o => esc(o.relativePath) + ' (' + esc(o.reason) + ')').join('; ') + '</div>';
        }
        html += '<div style="margin-top:8px;"><label>Optional note/question for reviewer</label><input id="sub-intent" style="width:100%" placeholder="Focus on error handling or edge cases..." /></div>';
        html += '<div class="row" style="margin-top:10px;"><button id="btn-submit-review" data-task="' + esc(task.id) + '">Submit for AI Review</button></div></div>';
      }

      const taskReviews = st.reviews
        .filter(r => !task || r.taskId === task.id)
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt));

      html += '<div class="card"><h3>Review History (' + taskReviews.length + ')</h3>';
      if (taskReviews.length === 0) {
        html += '<p class="muted">No reviews recorded yet.</p>';
      }
      for (const r of taskReviews) {
        html += '<div style="margin-top:10px;padding-top:10px;border-top:1px solid var(--vscode-panel-border);">' +
          '<div class="row" style="justify-content:space-between;">' +
          '<div><span class="badge">' + esc(r.decision) + '</span> <span class="badge">' + esc(r.submissionType) + '</span> ' +
          '<span class="muted">' + esc(r.createdAt) + ' · ' + esc(r.modelId) + '</span></div>' +
          (r.userAcceptedAt ? '<span class="badge">accepted ' + esc(r.userAcceptedAt) + '</span>' : '') +
          '</div>' +
          '<p>' + esc(r.summary) + '</p>' +
          (r.criteriaResults.length ? '<strong>Criteria:</strong><ul>' + r.criteriaResults.map(c =>
            '<li><span class="badge">' + esc(c.status) + '</span> ' + esc(c.description || c.criterionId) + ' — ' + esc(c.explanation) + '</li>'
          ).join('') + '</ul>' : '') +
          (r.findings.length ? '<strong>Findings:</strong><ul>' + r.findings.map(f =>
            '<li><span class="badge ' + (f.severity === 'error' ? 'error' : f.severity === 'warning' ? 'warn' : '') + '">' + esc(f.severity) + '</span> ' +
            (f.filePath ? '<a class="file-link" data-open-file="' + esc(f.filePath) + '" data-open-line="' + (f.startLine || 1) + '">' + esc(f.filePath) + (f.startLine ? ':' + f.startLine : '') + '</a>: ' : '') +
            esc(f.explanation) + '<br/><span class="muted">Next: ' + esc(f.suggestedNextStep) + '</span></li>'
          ).join('') + '</ul>' : '') +
          (r.learningFeedback.length ? '<strong>Learning Feedback:</strong><ul>' + r.learningFeedback.map(l => '<li>' + esc(l) + '</li>').join('') + '</ul>' : '') +
          '<p class="muted"><strong>Verification:</strong> ' + esc(r.verificationSummary) + '</p>' +
          '</div>';
      }
      html += '</div>';
      return html;
    }

    function renderVerificationTab(vm) {
      const st = vm.state;
      let html = '<div class="card"><h3>Verification Profiles</h3>' +
        '<p class="muted">Discovered or user-defined commands require explicit approval before first execution.</p>';
      for (const p of st.verificationProfiles) {
        html += '<div class="row" style="justify-content:space-between;padding:6px 0;border-top:1px solid var(--vscode-panel-border);">' +
          '<div><strong>' + esc(p.label) + '</strong> <code>' + esc(p.command) + '</code> ' +
          '<span class="badge">' + (p.approved ? 'approved' : 'needs approval') + '</span> ' +
          (p.requiredForAcceptance ? '<span class="badge">required</span>' : '') + '</div>' +
          '<button class="secondary" data-run-profile="' + esc(p.id) + '">Run</button></div>';
      }
      html += '<div class="row" style="margin-top:10px;"><button id="btn-run-verify">Run All Profiles</button></div></div>';

      html += '<div class="card"><h4>Add Verification Command</h4>' +
        '<div class="row"><input id="vp-label" placeholder="Label (e.g. Unit Tests)" style="flex:1" />' +
        '<input id="vp-cmd" placeholder="Command (e.g. npm test)" style="flex:2" />' +
        '<label><input type="checkbox" id="vp-req" /> Required</label>' +
        '<button class="secondary" id="btn-add-vp">Add</button></div></div>';

      html += '<div class="card"><h4>Recent Verification Runs (' + st.verificationRuns.length + ')</h4>';
      for (const r of [...st.verificationRuns].reverse().slice(0, 10)) {
        html += '<div style="padding:4px 0;border-top:1px solid var(--vscode-panel-border);">' +
          '<span class="badge ' + (r.status === 'passed' ? '' : 'error') + '">' + esc(r.status) + '</span> ' +
          '<strong>' + esc(r.profileLabel) + '</strong> (exit ' + esc(r.exitCode ?? 'n/a') + ', ' + (r.durationMs ?? 0) + 'ms) ' +
          '<span class="muted">' + esc(r.startedAt) + '</span>' +
          (r.outputSummary ? '<pre>' + esc(r.outputSummary) + '</pre>' : '') + '</div>';
      }
      html += '</div>';

      html += '<div class="card"><h4>Checkpoints (' + st.checkpoints.length + ')</h4>';
      for (const c of [...st.checkpoints].reverse().slice(0, 10)) {
        html += '<div style="padding:4px 0;border-top:1px solid var(--vscode-panel-border);">' +
          '<span class="badge">' + esc(c.status) + '</span> ' + esc(c.id.slice(0, 8)) + ' · ' + esc(c.createdAt) +
          ' · ' + c.changedPaths.length + ' paths' +
          (c.incompleteArtifactReason ? ' <span class="badge warn">' + esc(c.incompleteArtifactReason) + '</span>' : '') + '</div>';
      }
      html += '</div>';
      return html;
    }

    function renderRegressionsTab(vm) {
      const st = vm.state;
      let html = '<div class="banner"><strong>Correlation vs. Causation:</strong> A failure appearing after a task means it appeared in that interval — later changes can expose latent bugs from earlier work. Treat AI findings as hypotheses to verify.</div>';
      if (st.regressionEvents.length === 0) {
        return html + '<div class="card">No regressions detected.</div>';
      }
      for (const ev of [...st.regressionEvents].reverse()) {
        const inv = st.regressionInvestigations.find(i => i.regressionEventId === ev.id);
        html += '<div class="card">' +
          '<div class="row" style="justify-content:space-between;">' +
          '<h4>' + esc(ev.profileLabel) + ' <span class="badge warn">' + esc(ev.status) + '</span></h4>' +
          '<div class="row">' +
          '<button data-investigate="' + esc(ev.id) + '">AI Investigate</button>' +
          '<button class="secondary" data-reg-status="resolved" data-reg-id="' + esc(ev.id) + '">Mark Resolved</button>' +
          '<button class="secondary" data-reg-status="not-a-regression" data-reg-id="' + esc(ev.id) + '">Not a Regression</button>' +
          '</div></div>' +
          '<div class="muted">Detected: ' + esc(ev.createdAt) + ' | Affected paths: ' + esc(ev.affectedPaths.join(', ') || 'none') + '</div>';
        if (inv) {
          html += '<div style="margin-top:8px;"><p><strong>Summary:</strong> ' + esc(inv.summary) + '</p>' +
            '<strong>Suspected Causes (Hypotheses):</strong><ul>' +
            inv.suspectedCauses.map(c =>
              '<li><span class="badge">' + esc(c.confidence) + '</span> <strong>' + esc(c.hypothesis) + '</strong>' +
              '<br/><span class="muted">Evidence: ' + esc(c.evidence.join('; ')) + ' | Alternative: ' + esc(c.alternativeExplanation) + '</span></li>'
            ).join('') + '</ul>' +
            '<strong>Diagnostic Steps:</strong><ul>' + inv.diagnosticSteps.map(s => '<li>' + esc(s) + '</li>').join('') + '</ul>' +
            (inv.gitBisectGuidance ? '<p><strong>Git Bisect Guidance:</strong> ' + esc(inv.gitBisectGuidance) + '</p>' : '') +
            '<p class="muted">' + esc(inv.uncertaintyNotes) + '</p></div>';
        }
        html += '</div>';
      }
      return html;
    }

    function bindEvents() {
      document.querySelectorAll('[data-tab]').forEach(el => {
        el.addEventListener('click', () => send({ type: 'selectTab', tab: el.getAttribute('data-tab') }));
      });
      document.querySelectorAll('[data-select-task]').forEach(el => {
        el.addEventListener('click', () => send({ type: 'selectTask', taskId: el.getAttribute('data-select-task') }));
      });
      document.querySelectorAll('[data-open-file]').forEach(el => {
        el.addEventListener('click', () => {
          const line = Number(el.getAttribute('data-open-line') || '1');
          send({ type: 'openFile', filePath: el.getAttribute('data-open-file'), line });
        });
      });

      const byId = (id) => document.getElementById(id);
      byId('btn-config-provider')?.addEventListener('click', () => send({ type: 'configureProvider' }));
      byId('btn-test-provider')?.addEventListener('click', () => send({ type: 'testProviderConnection' }));
      byId('btn-sample-plan')?.addEventListener('click', () => send({ type: 'createSamplePlan' }));
      byId('btn-create-plan')?.addEventListener('click', () => {
        const goal = byId('init-goal')?.value || '';
        const constraintsRaw = byId('init-constraints')?.value || '';
        const constraints = constraintsRaw.split(/\\r?\\n/).map(s => s.trim()).filter(Boolean);
        send({ type: 'createPlan', goal, constraints });
      });
      byId('btn-approve-plan')?.addEventListener('click', () => send({ type: 'approvePlan' }));
      byId('sel-policy')?.addEventListener('change', (e) => send({ type: 'setAcceptancePolicy', policy: e.target.value }));
      byId('btn-start-task')?.addEventListener('click', (e) => send({ type: 'startTask', taskId: e.target.getAttribute('data-task') }));
      byId('btn-open-assistant')?.addEventListener('click', (e) => send({ type: 'openAssistant', taskId: e.target.getAttribute('data-task') }));
      byId('btn-block-task')?.addEventListener('click', (e) => {
        const taskId = e.target.getAttribute('data-task');
        send({ type: 'blockTask', taskId, reason: '' });
      });
      byId('btn-reopen-task')?.addEventListener('click', (e) => send({ type: 'reopenTask', taskId: e.target.getAttribute('data-task') }));
      byId('btn-save-task-edit')?.addEventListener('click', (e) => {
        send({
          type: 'updateTask',
          taskId: e.target.getAttribute('data-task'),
          title: byId('edit-task-title')?.value || '',
          description: byId('edit-task-desc')?.value || '',
          rationale: byId('edit-task-rationale')?.value || '',
        });
      });
      byId('btn-prep-preview')?.addEventListener('click', (e) => send({ type: 'prepareSubmissionPreview', taskId: e.target.getAttribute('data-task') }));
      byId('btn-submit-review')?.addEventListener('click', (e) => {
        const includedPaths = Array.from(document.querySelectorAll('.sub-file-cb:checked')).map(c => c.value);
        const unmaskedFindingIds = Array.from(document.querySelectorAll('.unmask-cb:checked')).map(c => c.value);
        const userIntent = byId('sub-intent')?.value || '';
        send({ type: 'submitTaskReview', taskId: e.target.getAttribute('data-task'), includedPaths, unmaskedFindingIds, userIntent });
      });
      byId('btn-accept-task')?.addEventListener('click', (e) => send({ type: 'acceptTask', taskId: e.target.getAttribute('data-task') }));
      byId('btn-run-verify')?.addEventListener('click', () => send({ type: 'runVerification' }));
      document.querySelectorAll('[data-run-profile]').forEach(el => {
        el.addEventListener('click', () => send({ type: 'runVerification', profileIds: [el.getAttribute('data-run-profile')] }));
      });
      byId('btn-add-vp')?.addEventListener('click', () => {
        send({
          type: 'addVerificationProfile',
          label: byId('vp-label')?.value || '',
          command: byId('vp-cmd')?.value || '',
          requiredForAcceptance: Boolean(byId('vp-req')?.checked),
        });
      });
      document.querySelectorAll('[data-investigate]').forEach(el => {
        el.addEventListener('click', () => send({ type: 'investigateRegression', regressionEventId: el.getAttribute('data-investigate') }));
      });
      document.querySelectorAll('[data-reg-status]').forEach(el => {
        el.addEventListener('click', () => send({
          type: 'updateRegressionStatus',
          regressionEventId: el.getAttribute('data-reg-id'),
          status: el.getAttribute('data-reg-status'),
        }));
      });
    }

    send({ type: 'ready' });
  </script>
</body>
</html>`;
}

export function buildAssistantHtml(cspSource: string, nonce: string): string {
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${cspSource} 'nonce-${nonce}'; script-src 'nonce-${nonce}';" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Learning Assistant — Task Help</title>
  <style nonce="${nonce}">${SHARED_STYLES}</style>
</head>
<body>
  <div id="app">Loading...</div>
  <script nonce="${nonce}">
    const vscode = acquireVsCodeApi();
    let vm = null;

    function esc(str) {
      return String(str ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
    }

    function send(msg) {
      vscode.postMessage(msg);
    }

    window.addEventListener('message', (event) => {
      const msg = event.data;
      if (msg && msg.type === 'assistantUpdate') {
        vm = msg.payload;
        render();
      }
    });

    function render() {
      const root = document.getElementById('app');
      if (!vm) return;
      if (!vm.state) {
        root.innerHTML = '<div class="card">Initialize a project plan first to ask task-scoped questions.</div>';
        return;
      }

      const task = vm.state.tasks.find(t => t.id === vm.taskId) ||
                   vm.state.tasks.find(t => t.id === vm.state.project.activeTaskId) ||
                   vm.state.tasks[0];
      if (!task) {
        root.innerHTML = '<div class="card">No task available.</div>';
        return;
      }

      const session = vm.state.assistanceSessions.find(s => s.taskId === task.id);
      const levelNames = {
        1: 'Level 1: Conceptual Hint',
        2: 'Level 2: Directional Hint',
        3: 'Level 3: Implementation Outline',
        4: 'Level 4: Detailed Assistance'
      };

      let html = '<div class="card"><h3>Task Help: ' + esc(task.title) + '</h3>' +
        '<div class="muted">Choose the level of assistance you want right now. Asking for more detail is never penalized.</div></div>';

      if (vm.errorMessage) {
        html += '<div class="banner error">' + esc(vm.errorMessage) + '</div>';
      }

      if (session && session.messages.length > 0) {
        for (const m of session.messages) {
          html += '<div class="card"><div class="row" style="justify-content:space-between;">' +
            '<strong>' + (m.role === 'user' ? 'You' : 'Mentor') + '</strong>' +
            (m.level ? '<span class="badge">' + esc(levelNames[m.level] || ('Level ' + m.level)) + '</span>' : '') +
            '</div><div style="white-space:pre-wrap;margin-top:6px;">' + esc(m.content) + '</div>';

          if (m.concepts && m.concepts.length) {
            html += '<div style="margin-top:6px;"><strong>Concepts:</strong> ' + m.concepts.map(c => '<span class="badge">' + esc(c) + '</span>').join(' ') + '</div>';
          }
          if (m.hints && m.hints.length) {
            html += '<div style="margin-top:6px;"><strong>Hints:</strong><ul>' + m.hints.map(h => '<li>' + esc(h) + '</li>').join('') + '</ul></div>';
          }
          if (m.proposedEdits && m.proposedEdits.length) {
            for (const ed of m.proposedEdits) {
              html += '<div class="card" style="margin-top:8px;">' +
                '<div class="row" style="justify-content:space-between;"><strong>Proposed Edit: ' + esc(ed.relativePath) + '</strong><span class="badge">' + esc(ed.status) + '</span></div>' +
                '<div class="muted">' + esc(ed.description) + '</div>' +
                '<pre>' + esc(ed.proposedContent) + '</pre>' +
                (ed.status === 'pending'
                  ? '<div class="row"><button data-approve-edit="' + esc(ed.id) + '" data-msg="' + esc(m.id) + '" data-session="' + esc(session.id) + '">Approve & Apply Edit</button>' +
                    '<button class="secondary" data-reject-edit="' + esc(ed.id) + '" data-msg="' + esc(m.id) + '" data-session="' + esc(session.id) + '">Reject</button></div>'
                  : '') + '</div>';
            }
          }
          html += '</div>';
        }
      } else {
        html += '<div class="card muted">No messages yet for this task. Ask a conceptual question or ask where to start.</div>';
      }

      html += '<div class="card">' +
        '<div class="row" style="margin-bottom:8px;">' +
        '<label><strong>Help Level:</strong></label>' +
        '<select id="help-level">' +
        [1, 2, 3, 4].map(lvl => '<option value="' + lvl + '"' + (vm.selectedLevel === lvl ? ' selected' : '') + '>' + esc(levelNames[lvl]) + '</option>').join('') +
        '</select></div>' +
        '<textarea id="help-question" placeholder="Ask a question about this task..."></textarea>' +
        '<div class="row" style="margin-top:8px;">' +
        '<button id="btn-ask-help" data-task="' + esc(task.id) + '" ' + (vm.busy ? 'disabled' : '') + '>' + (vm.busy ? 'Thinking...' : 'Ask Assistant') + '</button>' +
        (vm.busy ? '<button class="secondary" id="btn-cancel-help" data-task="' + esc(task.id) + '">Cancel</button>' : '') +
        '</div></div>';

      root.innerHTML = html;

      document.getElementById('btn-ask-help')?.addEventListener('click', (e) => {
        const taskId = e.target.getAttribute('data-task');
        const level = Number(document.getElementById('help-level')?.value || '1');
        const question = document.getElementById('help-question')?.value || '';
        send({ type: 'askHelp', taskId, level, question });
      });
      document.getElementById('btn-cancel-help')?.addEventListener('click', (e) => {
        send({ type: 'cancelOperation', scopeKey: 'help:' + e.target.getAttribute('data-task') });
      });
      document.querySelectorAll('[data-approve-edit]').forEach(el => {
        el.addEventListener('click', () => send({
          type: 'approveProposedEdit',
          sessionId: el.getAttribute('data-session'),
          messageId: el.getAttribute('data-msg'),
          editId: el.getAttribute('data-approve-edit'),
        }));
      });
      document.querySelectorAll('[data-reject-edit]').forEach(el => {
        el.addEventListener('click', () => send({
          type: 'rejectProposedEdit',
          sessionId: el.getAttribute('data-session'),
          messageId: el.getAttribute('data-msg'),
          editId: el.getAttribute('data-reject-edit'),
        }));
      });
    }

    send({ type: 'ready' });
  </script>
</body>
</html>`;
}
