/* AI assistant (admin): the library of models that may write rule SQL, and
 * which one does it. Kept the way the Report Library is kept — add, edit, try
 * and delete — because the providers release models faster than Charlie
 * ships, so adding one must not need a new build.
 *
 * A model belongs to a provider (Anthropic, OpenAI, Google Gemini), and the
 * server shapes the request for whichever it is. An endpoint of its own takes
 * a model through a gateway, a proxy or a self-hosted copy without a release.
 *
 * Each model carries its own API key, typed when the model is added or edited.
 * It is sealed in the database and used for that model's requests - the SQL the
 * assistant writes for validation goes out under the active model's key. The
 * key is never read back to the browser: the form shows only whether one is
 * stored, and a blank key box leaves it as it is. */

import {
  Button,
  ConfirmModal,
  cx,
  Modal,
  PageHeader,
  Panel,
  PanelHeader,
  Pill,
  StatCard,
  Switch,
  TableWrap,
} from '@charlie/ui';
import { useRef, useState, type FormEvent } from 'react';

import {
  EFFORTS,
  useAiLibrary,
  useAiModelActions,
  useAiModels,
  useAiStatus,
  useAiSwitches,
  type AiModel,
  type AiModelCategory,
  type AiModelInput,
  type AiProvider,
  type AiStatus,
  type AiTry,
} from '../api/runs';
import { plural, relTime } from '../lib/format';
import { PageState } from '../lib/Loading';
import { SaveLine } from '../lib/SaveLine';
import { useAutosave } from '../lib/useAutosave';
import { quietly, useRun } from '../lib/useRun';
import { usePageShortcuts } from '../lib/shortcuts';

/** The tabs use the plural; a model's kind in the table, the singular. */
const CATEGORY_TABS: Array<{ id: AiModelCategory; label: string; one: string }> = [
  { id: 'writing', label: 'Writing', one: 'Writing' },
  { id: 'drafting', label: 'Drafting', one: 'Drafting' },
  { id: 'review', label: 'Review', one: 'Review' },
];

/** The providers the server can talk to, with what each one's model ids and
 *  keys look like - so the form says what to type rather than assuming
 *  everything is a Claude model. */
const PROVIDERS: Array<{ id: AiProvider; label: string; model: string; key: string }> = [
  { id: 'anthropic', label: 'Anthropic', model: 'claude-opus-5', key: 'sk-ant-…' },
  { id: 'openai', label: 'OpenAI', model: 'gpt-…', key: 'sk-…' },
  { id: 'gemini', label: 'Google Gemini', model: 'gemini-…', key: 'AIza…' },
];

const providerLabel = (id: string) => PROVIDERS.find((p) => p.id === id)?.label ?? id;

const EMPTY: AiModelInput = {
  name: '',
  modelId: '',
  role: '',
  category: 'writing',
  effort: 'medium',
  maxTokens: 8000,
  attempts: 4,
  provider: 'anthropic',
  baseUrl: '',
};

function ModelForm({ model, onClose }: { model?: AiModel; onClose: () => void }) {
  const { save } = useAiLibrary();
  const run = useRun();
  const [form, setForm] = useState<AiModelInput>(
    model
      ? {
          name: model.name,
          modelId: model.modelId,
          role: model.role,
          category: model.category,
          effort: model.effort,
          maxTokens: model.maxTokens,
          attempts: model.attempts,
          provider: model.provider,
          baseUrl: model.baseUrl,
        }
      : EMPTY,
  );
  // What this provider's ids and keys look like, for the boxes below.
  const shape = PROVIDERS.find((p) => p.id === form.provider) ?? PROVIDERS[0]!;
  // Headers are not edited here. They came from a pasted curl, and leaving
  // them out of the body is what keeps them.
  const extra = Object.keys(model?.headers ?? {});
  // Its own state, like the pod password: never prefilled, and only sent when
  // something was typed.
  const [apiKey, setApiKey] = useState('');
  const set = <K extends keyof AiModelInput>(key: K, value: AiModelInput[K]) =>
    setForm((f) => ({ ...f, [key]: value }));

  /* A model that exists writes its settings as they are set. Not its key:
     storing a secret is an act, and a key half typed is a key that does not
     work - so that one keeps its button, and sends nothing until it is
     pressed. */
  const auto = useAutosave({
    initial: form,
    can: (values: AiModelInput) =>
      !values.name.trim() ? 'a model needs a name' : values.modelId.trim() ? '' : 'a model needs an id',
    save: (values: AiModelInput) => save.mutateAsync({ id: model?.id, ...values }),
  });
  const autosaves = !!model;
  const keep = (next: Partial<AiModelInput> = {}) => {
    if (autosaves) auto.flush({ ...form, ...next });
  };
  const keyWaiting = !!apiKey.trim();

  function close() {
    keep();
    onClose();
  }

  const submit = (event: FormEvent) => {
    event.preventDefault();
    const key = apiKey.trim();
    const body: AiModelInput = key ? { ...form, apiKey: key } : form;
    quietly(
      run(
        () => save.mutateAsync({ id: model?.id, ...body }),
        model ? `Key stored for ${form.name}` : `Added ${form.name}`,
      ).then(model ? () => setApiKey('') : onClose),
    );
  };

  return (
    <Modal
      open
      onOpenChange={(open) => !open && close()}
      title={model ? `Edit ${model.name}` : 'Add model'}
      footLeft={autosaves ? <SaveLine state={auto.state} idle="Settings save as you leave each field" /> : undefined}
      foot={
        <>
          <Button onClick={close}>{model ? 'Close' : 'Cancel'}</Button>
          {/* For a model that exists the button is for the key alone, which
              is why it is only offered once something has been typed in it. */}
          {(!model || keyWaiting) && (
            <Button variant="primary" disabled={save.isPending || !form.name || !form.modelId} onClick={submit}>
              {model ? 'Store the key' : 'Add model'}
            </Button>
          )}
        </>
      }
    >
      <form className="form-grid" onSubmit={submit}>
        <div className="form-field full">
          <label htmlFor="m_name">Name</label>
          <input
            id="m_name"
            value={form.name}
            onChange={(e) => set('name', e.target.value)}
            onBlur={() => keep()}
            autoFocus
          />
          <span className="field-hint">What this model is called here, such as “SQL Author”.</span>
        </div>
        <div className="form-field full">
          <label htmlFor="m_id">Model id</label>
          <input
            id="m_id"
            className="mono"
            value={form.modelId}
            placeholder={shape.model}
            onChange={(e) => set('modelId', e.target.value)}
            onBlur={() => keep()}
          />
          <span className="field-hint">
            Sent to {shape.label} exactly as written. Try the model after saving to find out whether it was right.
          </span>
        </div>
        <div className="form-field full">
          <label htmlFor="m_role">Good for</label>
          <input
            id="m_role"
            value={form.role}
            placeholder="English to PostgreSQL"
            onChange={(e) => set('role', e.target.value)}
            onBlur={() => keep()}
          />
        </div>
        <div className="form-field">
          <label htmlFor="m_provider">Provider</label>
          <select
            id="m_provider"
            value={form.provider}
            onChange={(e) => {
              set('provider', e.target.value as AiProvider);
              keep({ provider: e.target.value as AiProvider });
            }}
          >
            {PROVIDERS.map((p) => (
              <option key={p.id} value={p.id}>
                {p.label}
              </option>
            ))}
          </select>
          <span className="field-hint">Which API its requests are shaped for.</span>
        </div>
        <div className="form-field">
          <label htmlFor="m_cat">Kind</label>
          <select
            id="m_cat"
            value={form.category}
            onChange={(e) => {
              set('category', e.target.value as AiModelCategory);
              keep({ category: e.target.value as AiModelCategory });
            }}
          >
            {CATEGORY_TABS.map((c) => (
              <option key={c.id} value={c.id}>
                {c.one}
              </option>
            ))}
          </select>
        </div>
        <div className="form-field">
          <label htmlFor="m_effort">Effort</label>
          <select
            id="m_effort"
            value={form.effort}
            onChange={(e) => {
              set('effort', e.target.value);
              keep({ effort: e.target.value });
            }}
          >
            {EFFORTS.map((e) => (
              <option key={e}>{e}</option>
            ))}
          </select>
          <span className="field-hint">Ignored by models that take no effort setting.</span>
        </div>
        <div className="form-field">
          <label htmlFor="m_tokens">Max tokens</label>
          <input
            id="m_tokens"
            type="number"
            min={256}
            max={64000}
            value={form.maxTokens}
            onChange={(e) => set('maxTokens', Number(e.target.value))}
            onBlur={() => keep()}
          />
          <span className="field-hint">Thinking models need room: 16000 is a good start.</span>
        </div>
        <div className="form-field">
          <label htmlFor="m_attempts">Attempts per rule</label>
          <select
            id="m_attempts"
            value={form.attempts}
            onChange={(e) => {
              set('attempts', Number(e.target.value));
              keep({ attempts: Number(e.target.value) });
            }}
          >
            {[1, 2, 3, 4, 5].map((n) => (
              <option key={n} value={n}>
                {n === 1 ? '1 attempt' : `up to ${n} attempts`}
              </option>
            ))}
          </select>
          <span className="field-hint">
            How often this model is handed its own errors and asked again when it writes a rule. Each pass is a round
            trip, so four can take a minute or two.
          </span>
        </div>
        <div className="form-field full">
          <label htmlFor="m_base">Endpoint</label>
          <input
            id="m_base"
            className="mono"
            value={form.baseUrl}
            placeholder={`Default: ${shape.label}’s own`}
            onChange={(e) => set('baseUrl', e.target.value)}
            onBlur={() => keep()}
            maxLength={300}
          />
          <span className="field-hint">
            Leave it empty for {shape.label}’s own API. Set it to reach the model through a gateway, a proxy or a
            self-hosted copy.
          </span>
          {extra.length > 0 && (
            <span className="field-hint">
              Also sending {extra.length === 1 ? 'the header' : `${extra.length} headers`}{' '}
              <span className="mono">{extra.join(', ')}</span>, kept from the curl this model was read from.
            </span>
          )}
        </div>
        <div className="form-field full">
          <label htmlFor="m_key">API key</label>
          <input
            id="m_key"
            type="password"
            autoComplete="new-password"
            value={apiKey}
            onChange={(e) => setApiKey(e.target.value)}
            placeholder={model?.keySet ? 'Leave empty to keep the stored key' : shape.key}
            maxLength={400}
          />
          <span className="field-hint secret-state">{model?.keySet ? 'Stored' : 'No key stored'}</span>
          <span className="field-hint">
            This model&apos;s own key. Stored encrypted on this server, never shown again, and used for the SQL it
            writes while it is the active model.
          </span>
        </div>
      </form>
    </Modal>
  );
}

/* What the rule library may offer an author instead of a blank SQL box.
 *
 * Two of them, and two switches rather than one, because they are different
 * decisions about different money. Describing a rule spends the active
 * model's key on every attempt and sends the component's tables to whoever
 * serves that model. The copied brief spends nothing and reaches a model
 * this server has never been told about - it is the author's own ChatGPT
 * tab, and what it writes comes back through the same verification as
 * anything typed by hand.
 *
 * Both were constants in the build until now, and both are off until an
 * administrator says otherwise. Neither is a question the person packaging
 * the console should be answering on a customer's behalf. */
function Offers({ status }: { status: AiStatus }) {
  const offers = useAiSwitches();
  const run = useRun();
  const throwIt = (field: 'nlpEnabled' | 'promptEnabled', on: boolean, said: string) =>
    quietly(run(() => offers.mutateAsync({ [field]: on }), `${said} is ${on ? 'on' : 'off'}`));

  return (
    <Panel>
      <PanelHeader
        title="What the rule editor offers"
        intro="Two ways to have a rule written instead of typing the SQL. Each appears in the Rule library as soon as it is turned on here."
      />
      <div className="panel-pad form-grid">
        <div className="form-field full">
          <label htmlFor="ai_nlp">Describe it in plain English (NLP)</label>
          <div id="ai_nlp">
            <Switch
              checked={status.nlpEnabled}
              onChange={(on) => throwIt('nlpEnabled', on, 'Describing a rule')}
              label="Describe it in plain English"
              disabled={offers.isPending}
            />
          </div>
          <span className="field-hint">
            A tab in the rule editor: the author says what the rule has to catch, and the active model writes the SQL.
            What comes back is checked against the component&apos;s schema, tested and approved like any other rule.
            Every attempt spends that model&apos;s API key.
            {!status.configured && ' The tab stays hidden until a model with a key is active.'}
          </span>
        </div>
        <div className="form-field full">
          <label htmlFor="ai_prompt">Copy prompt</label>
          <div id="ai_prompt">
            <Switch
              checked={status.promptEnabled}
              onChange={(on) => throwIt('promptEnabled', on, 'Copy prompt')}
              label="Copy prompt"
              disabled={offers.isPending}
            />
          </div>
          <span className="field-hint">
            A button in the rule editor that copies a brief describing the component&apos;s tables, spelt the way a rule
            has to spell them, to paste into whichever assistant the author already has open. Nothing leaves this
            server, no key is spent, and the SQL that comes back is pasted in and verified like any other.
          </span>
        </div>
      </div>
    </Panel>
  );
}

/** Asks the model for one trivial rule, with the settings the real call
 * sends, and shows what came back. Nothing is saved. */
function TryDialog({ model, onClose }: { model: AiModel; onClose: () => void }) {
  const { tryOn } = useAiLibrary();
  const run = useRun();
  const [answer, setAnswer] = useState<AiTry | null>(null);

  return (
    <Modal
      open
      onOpenChange={(open) => !open && onClose()}
      title={`Try ${model.name}`}
      size="large"
      foot={
        <>
          <Button onClick={onClose}>Close</Button>
          <Button
            variant="primary"
            disabled={tryOn.isPending}
            onClick={() =>
              quietly(
                run(
                  () => tryOn.mutateAsync(model.id),
                  // What the model said is the dialog's to show; a failure
                  // is shown there too, with the reason it gave.
                  (t) => (t.ok ? `${model.name} wrote a rule` : ''),
                  // A real call to the provider, with this model's own
                  // effort and thinking settings - which are exactly the
                  // settings that make one take a while.
                  { key: `ai-try:${model.id}`, title: `Asking ${model.name}`, detail: model.modelId },
                ).then(setAnswer),
              )
            }
          >
            {tryOn.isPending ? 'Asking…' : 'Ask for a rule'}
          </Button>
        </>
      }
    >
      <div className="tab-note">
        Asks <span className="mono">{model.modelId}</span> for one trivial rule, sending the same effort, thinking and
        fallback settings a real request sends. Nothing is saved.
      </div>
      {answer &&
        (answer.ok ? (
          <>
            <div className="verdict ok panel-inset">
              Answered in {answer.ms} ms as <span className="mono">{answer.model}</span>
              {answer.usage.output_tokens ? ` · ${answer.usage.output_tokens} output tokens` : ''}
            </div>
            <div className="code-block">{answer.sql}</div>
            <div className="tab-note">{answer.explanation}</div>
          </>
        ) : (
          <div className="verdict err panel-inset">{answer.error || 'The model returned no SQL.'}</div>
        ))}
    </Modal>
  );
}

export function AiPage() {
  const status = useAiStatus();
  const models = useAiModels();
  const change = useAiModelActions();
  const { remove } = useAiLibrary();
  const run = useRun();
  const [text, setText] = useState('');
  const [category, setCategory] = useState<AiModelCategory | null>(null);
  const [editing, setEditing] = useState<AiModel | 'new' | null>(null);
  // The box the page's `/` puts the caret in.
  const filterBox = useRef<HTMLInputElement | null>(null);
  /* The page's own keys: the button in its header, and the box that narrows
   * the list. */
  usePageShortcuts([
    { key: 'n', label: 'Add model', run: () => setEditing('new') },
    { key: '/', label: 'Filter the models', run: () => filterBox.current?.focus() },
  ]);
  const [trying, setTrying] = useState<AiModel | null>(null);
  const [deleting, setDeleting] = useState<AiModel | null>(null);

  if (!status.data || !models.data) return <PageState error={status.error ?? models.error} />;
  const s = status.data;
  const all = models.data;
  const needle = text.trim().toLowerCase();
  const shown = all.filter(
    (m) =>
      (category === null || m.category === category) &&
      (!needle || `${m.name} ${m.modelId} ${m.role}`.toLowerCase().includes(needle)),
  );
  const newest = [...all].sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0];

  return (
    <div className="page">
      <PageHeader
        title="AI assistant"
        intro="Turns plain English into verified SQL."
        actions={
          <Button variant="primary" onClick={() => setEditing('new')}>
            + Add model
          </Button>
        }
      />

      <div className="stat-grid">
        <StatCard title="Models" value={all.length} sub={s.configured ? 'Assistant is on' : 'Assistant is off'} />
        <StatCard
          title="Active model"
          value={s.activeModel || '—'}
          sub={s.activeModel ? 'Writes the SQL' : 'Use one, below'}
        />
        <StatCard
          title="API key"
          value={s.apiKeySet ? 'Set' : 'Not set'}
          sub={s.apiKeySet ? 'On the active model' : 'Set one on the active model'}
        />
        <StatCard
          title="Last added"
          value={newest ? relTime(newest.createdAt) : '—'}
          sub={newest ? `${newest.name}, by ${newest.createdBy}` : undefined}
        />
      </div>

      {s.lastError && <div className="verdict err panel-inset">Last problem: {s.lastError}</div>}

      <Offers status={s} />

      <div className="cloud-toolbar">
        <input
          ref={filterBox}
          aria-label="Filter the models"
          placeholder="Filter by name, model id or what it’s good for…"
          value={text}
          onChange={(e) => setText(e.target.value)}
        />
        <div className="view-toggle rl-cats" role="group" aria-label="Kind">
          {[{ id: null, label: 'All' }, ...CATEGORY_TABS].map((tab) => (
            <button
              type="button"
              key={tab.label}
              className={cx('view-opt', category === tab.id && 'active')}
              aria-pressed={category === tab.id}
              onClick={() => setCategory(tab.id)}
            >
              {tab.label}{' '}
              <span className="rl-cat-n">
                {tab.id === null ? all.length : all.filter((m) => m.category === tab.id).length}
              </span>
            </button>
          ))}
        </div>
      </div>

      <Panel>
        <TableWrap label="Models">
          <table className="table">
            <thead>
              <tr>
                <th>Model</th>
                <th>Good for</th>
                <th>Kind</th>
                <th>Effort</th>
                <th>Added</th>
                <th>
                  <span className="visually-hidden">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {shown.map((m) => (
                <tr key={m.id}>
                  <td>
                    <div className="rl-name">{m.name}</div>
                    <div className="rl-path mono">{m.modelId}</div>
                    <div className="rl-path dim">
                      {providerLabel(m.provider)}
                      {m.baseUrl && ` · ${m.baseUrl}`}
                    </div>
                    {!m.keySet && (
                      <Pill tone="warning" dot>
                        No API key
                      </Pill>
                    )}
                  </td>
                  <td>
                    {m.role || <span className="dim">—</span>}
                    <div className="rl-path dim">
                      {m.maxTokens.toLocaleString()} max tokens · {plural(m.attempts, 'attempt')} per rule
                    </div>
                  </td>
                  <td>
                    <span className={cx('rl-type', `is-${m.category}`)}>
                      {CATEGORY_TABS.find((c) => c.id === m.category)?.one}
                    </span>
                  </td>
                  <td>
                    {m.supportsEffort ? (
                      <select
                        className="effort-select"
                        aria-label={`Effort for ${m.name}`}
                        value={m.effort}
                        onChange={(e) =>
                          quietly(
                            run(
                              () => change.mutateAsync({ id: m.id, effort: e.target.value }),
                              `Effort set to ${e.target.value}`,
                            ),
                          )
                        }
                      >
                        {EFFORTS.map((e) => (
                          <option key={e}>{e}</option>
                        ))}
                      </select>
                    ) : (
                      <span className="dim" title="This model takes no effort setting">
                        —
                      </span>
                    )}
                  </td>
                  <td className="dim">
                    {relTime(m.createdAt)}
                    {m.createdBy && ` · ${m.createdBy}`}
                  </td>
                  <td className="right">
                    <div className="rl-actions">
                      {m.active ? (
                        <Pill tone="success" dot>
                          Active
                        </Pill>
                      ) : (
                        <Button
                          size="sm"
                          aria-label={`Use ${m.name}`}
                          onClick={() =>
                            quietly(
                              run(() => change.mutateAsync({ id: m.id, active: true }), `${m.name} is now active`),
                            )
                          }
                        >
                          Use this
                        </Button>
                      )}
                      <Button size="sm" variant="primary" onClick={() => setTrying(m)}>
                        Try
                      </Button>
                      <Button size="sm" onClick={() => setEditing(m)}>
                        Edit
                      </Button>
                      <Button
                        size="sm"
                        variant="danger"
                        disabled={m.active}
                        title={m.active ? 'Make another model active first' : undefined}
                        onClick={() => setDeleting(m)}
                      >
                        Delete
                      </Button>
                    </div>
                  </td>
                </tr>
              ))}
              {!shown.length && (
                <tr>
                  <td colSpan={6} className="empty-note">
                    {all.length
                      ? 'No models match that filter.'
                      : 'No models yet. Add the Claude model that should write rule SQL.'}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </TableWrap>
        <div className="tab-note">
          Generated SQL is checked against the component&apos;s schema before it can be saved: unknown tables and
          anything that writes are refused. It is saved as a draft, tested in the sandbox and approved like any other
          rule. Every request, and its answer, is kept in the audit trail. Each person may make {s.requestsPerHour}{' '}
          requests an hour.
        </div>
      </Panel>

      {editing && <ModelForm model={editing === 'new' ? undefined : editing} onClose={() => setEditing(null)} />}
      {trying && <TryDialog model={trying} onClose={() => setTrying(null)} />}
      {deleting && (
        <ConfirmModal
          open
          onOpenChange={(open) => !open && setDeleting(null)}
          title="Delete model"
          confirmLabel="Delete model"
          danger
          onConfirm={() => run(() => remove.mutateAsync(deleting.id), `Deleted ${deleting.name}`)}
        >
          Remove <b>{deleting.name}</b> from the library? Rules already written with it are unaffected.
        </ConfirmModal>
      )}
    </div>
  );
}
