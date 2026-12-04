/* What the front page says, as data.
 *
 * Every claim here is one the console can be held to: the capabilities are
 * the pages in `app/pages.ts` and their own one-line intros, the pipeline is
 * the four stations a row actually passes through, and the governance list is
 * what a finished load leaves behind. Nothing on this page asserts a number
 * the product cannot show you - no uptime, no customer count, no logos we do
 * not have. A front door that oversells is a support ticket later.
 *
 * It is data rather than markup so the page is one shape per section and the
 * copy can be read, reviewed and changed without touching a component.
 */

/** The anchor nav in the header, and the same list at the foot. */
export const NAV = [
  { id: 'how', label: 'How it works' },
  { id: 'capabilities', label: 'Capabilities' },
  { id: 'governance', label: 'Governance' },
  { id: 'faq', label: 'FAQ' },
] as const;

/** Three things that are true of the console, under the hero. Capability,
 *  not metrics: a stat tile with an invented number in it is a lie with a
 *  border round it. */
export const ASSURANCES = [
  { k: 'Four stations', v: 'workbook → keys → rules → pod' },
  { k: 'Rules in a sandbox', v: 'tested and approved before they run' },
  { k: 'Nothing thrown away', v: 'every record, rule and reply is kept' },
] as const;

/** The pipeline, in order. `said` is the one-liner; `detail` is for the
 *  person who already knows what HDL is and wants to know if we do. */
export const STEPS = [
  {
    no: '01',
    name: 'Workbook',
    said: 'It starts as somebody’s spreadsheet.',
    detail:
      'One sheet per component, exactly as the customer typed it. charlie matches the sheets in a workbook to the HDL catalog by name, and says plainly which ones it could not place.',
    meta: '31 sheets in one Worker load',
  },
  {
    no: '02',
    name: 'Source keys',
    said: 'Mapped once, kept for good.',
    detail:
      'Build a key per record from the counts you name. A person number on its own gives one worker’s two work relationships the same key, and Fusion reads two records as one — add the iterator and the duplicate goes.',
    meta: 'SourceSystemId = {PersonNumber}_{Iterator}',
  },
  {
    no: '03',
    name: 'Rules',
    said: 'Nothing leaves until your rules say so.',
    detail:
      'Checks run in a sandbox against the staged data before a file is built. A record that fails is held with its reason and its record number — it is not dropped, and it does not reach Oracle.',
    meta: 'Approved checks only',
  },
  {
    no: '04',
    name: 'Pod',
    said: 'Loaded, in Oracle’s own words.',
    detail:
      'A validated .dat goes up to the pod you chose, and the reply comes back message by message, record by record, stored next to the file that caused it.',
    meta: 'HDL import, with its reply',
  },
] as const;

/** The console's own pages, with their own intros. Keep these in step with
 *  `app/pages.ts`: this is the same product described once. */
export const CAPABILITIES = [
  {
    icon: 'workspace',
    name: 'Workspaces',
    said: 'Each pairs a pod with part of the HDL catalog, so a team sees the objects it owns and no others.',
  },
  {
    icon: 'library',
    name: 'HDL library',
    said: 'Modules, business objects and components, each with the golden template a load is built from.',
  },
  {
    icon: 'rules',
    name: 'Rules',
    said: 'Checks that run before data loads. Written, tested and approved before they are ever used on a load.',
  },
  {
    icon: 'runs',
    name: 'Runs',
    said: 'Every push to a pod, what went in it, how long it took and what Oracle said back.',
  },
  {
    icon: 'reports',
    name: 'Reports',
    said: 'BI Publisher reports, shared by every pod, run without leaving the console.',
  },
  {
    icon: 'pods',
    name: 'Pods',
    said: 'Register an environment once. Every workspace that is allowed to push to it pushes through that one record.',
  },
  {
    icon: 'audit',
    name: 'Audit',
    said: 'Who changed what, when, and what it looked like before they changed it.',
  },
  {
    icon: 'ai',
    name: 'Ask in English',
    said: 'Turns a plain question into verified SQL, so finding out does not need a ticket.',
  },
] as const;

/** What is still here when somebody asks next March. The product's strongest
 *  argument, so it gets a section rather than a bullet. */
export const KEPT = [
  { what: 'The workbook', said: 'exactly as the customer sent it, sheet for sheet' },
  { what: 'The .dat that went up', said: 'and the checksum of the bytes we sent' },
  { what: 'Every rule that ran', said: 'its version, its verdict and the records it held' },
  { what: 'Oracle’s reply', said: 'message by message, record by record' },
] as const;

/** Three things the console does about access and data, each one visible in
 *  the product rather than on a certificate page. */
export const CONTROLS = [
  {
    name: 'Access is granted per workspace',
    said: 'Not per person, globally. A role on one workspace says nothing about any other, and the API enforces it independently of the screen.',
  },
  {
    name: 'Rules are approved before use',
    said: 'A check is authored, tested against staged data and approved. Only approved rules run on a load, and the run records which version ran.',
  },
  {
    name: 'It stays inside your network',
    said: 'The console is served from your deployment and fetches no fonts, scripts or telemetry from anywhere else. Your HCM data goes to your pod and nowhere else.',
  },
] as const;

/** Who sits in front of it. Straight from the three roles the routes guard. */
export const ROLES = [
  {
    role: 'Implementation analysts',
    said: 'Open a workspace, map a workbook, fix what the rules held, and push when it is clean.',
  },
  {
    role: 'Programme leads',
    said: 'See where every pod and workspace stands, which loads are waiting and which failed, without asking anyone.',
  },
  {
    role: 'Customer teams',
    said: 'Upload the workbook, watch it go in, and read what Oracle said about their own data.',
  },
] as const;

export const FAQ = [
  {
    q: 'Is there anything to install?',
    a: 'No. charlie runs in the browser, and the pods it loads into are your own Oracle Fusion environments. Your Mythics contact deploys the console; there is no desktop agent and no spreadsheet add-in.',
  },
  {
    q: 'What happens to a record that fails a rule?',
    a: 'It is held, with the rule that stopped it and the record number it belongs to. The rest of the load carries on. Nothing that failed a check is written into the file that goes to Oracle, so a pod never sees a record your rules refused.',
  },
  {
    q: 'Can we see what was loaded last March?',
    a: 'Yes — the workbook as it arrived, the .dat that went up with its checksum, every rule that ran with its verdict, and Oracle’s reply. A load can be explained eleven months later without anyone having to remember it.',
  },
  {
    q: 'Which business objects are supported?',
    a: 'Everything in the HDL library: modules, business objects and components, each with a golden template. Worker is the busiest — 31 sheets in a single workbook — and the same pipeline runs for the rest.',
  },
  {
    q: 'How do we get an account?',
    a: 'An administrator creates it and grants access workspace by workspace. If you need one, ask your Mythics contact rather than signing up — there is deliberately no self-service door into customer HCM data.',
  },
] as const;
