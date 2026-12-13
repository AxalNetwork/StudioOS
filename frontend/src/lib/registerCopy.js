/**
 * #4651 — the entry copy of /register by audience, and its heading. Moved out of RegisterPage.jsx so it can be tested:
 * that page reads `import.meta.env` at load and cannot be imported under `node --test`.
 *
 * An advisor subscription is not a pitch: the `advisor` lane has its own words. The Worker's register route takes no
 * `advisor` role (only founder, partner and investor), so none is sent for it: the advisor profile is chosen after the
 * account exists (`LANE_ROLE.advisor` is undefined).
 */
export const LANES = Object.freeze(['partner', 'investor', 'lp', 'founder', 'advisor']);

export const LANE_COPY = Object.freeze({
  partner: {
    title: 'Create your Partner account',
    desc: "Creating an account is free — no password to remember, we'll email you a secure link. Your partner membership and profile are reviewed before deals open.",
  },
  // #6983 (X1): the investor page's own lane. No claim about deals or evidence.
  investor: {
    title: 'Create your investor account',
    desc: 'Creating an account is free. Your membership is reviewed before your workspace opens.',
  },
  lp: {
    title: 'Open your LP Account',
    desc: "Track commitments, calls, and distributions. Creating an account is free — no password to remember, we'll email you a secure link. Your membership is reviewed before your workspace opens.",
  },
  advisor: {
    title: 'Create your Advisor account',
    desc: "Creating an account is free — no password to remember, we'll email you a secure link. Your membership and advisor profile are confirmed before you can subscribe.",
  },
  founder: {
    title: 'Create your founder account',
    // Founder-journey audit — this used to promise a fixed scoring turnaround measured in hours. Nothing enforces any
    // such SLA: a fresh signup holds in the exploring review queue until an admin sends the binding agreement, and
    // scoring is SELF-SERVE (the founder runs it from /scoring / the Lab) once the workspace opens. Promise what the
    // system actually does. (founder_journey_guards.test.mjs greps RegisterPage.jsx for timed-SLA copy.)
    desc: "Creating an account is free. Your founder workspace (Validate, Build, Raise and Grow, with self-serve venture scoring) opens once the Axal team has reviewed your profile and you have signed the membership agreement. No password to remember; we'll email you a secure link.",
  },
});

/**
 * #4578 (D4578): what the steps after this page are, as the Worker runs them. `POST /api/auth/register` creates the
 * account at once (role `exploring`); the Axal team reviews the membership and sends a membership agreement; only once
 * that agreement is signed does an admin give the account its role, and the role (not a plan) is what opens a member
 * workspace, Grow included. Nothing here is a timing promise.
 */
export const MEMBERSHIP_STEPS = 'We create your account when you request your signup link. Confirm your email to sign in. The Axal team reviews your membership and sends an agreement to sign. After you sign it, the team enables your workspace.';

/**
 * The register page's email actions. A new account's link is not a sign-in link: the email says "Finish creating your
 * Axal VC account" (`auth_signup_link`), so the page says the same. A returning address (409 on register) keeps the
 * sign-in wording, because that is the email it gets.
 */
export const REGISTER_ACTIONS = Object.freeze({
  submit: 'Email me a link to create my account',
  sending: 'Sending link…',
  sentSignup: "We've sent a link to finish creating your account to",
  sentSignin: "This email already has an account. We've sent a sign-in link to",
  resendSignup: 'Resend the link',
  resendSignin: 'Resend sign-in link',
});

/** The lane → the role the Worker's register route takes; `lp` folds into investor, and an advisor sends none. */
export const LANE_ROLE = Object.freeze({ partner: 'partner', investor: 'investor', lp: 'investor', founder: 'founder', advisor: undefined });

/**
 * D6989 (#6989): /register with `product=spinout-lab`. Applying to the Lab starts with an account, so the heading says
 * so, and the stages are the order the code allows: `POST /api/auth/register` creates the account (role `exploring`);
 * confirming the email signs the member in; `POST /api/spinout-lab/apply` takes an explorer's application at once
 * (`routes/spinout_lab.ts`: founder or exploring); the team reviews the membership and sends the agreement; once it is
 * signed an admin gives the role that opens the workspace (`MEMBERSHIP_STEPS`). No timing is promised.
 */
export const SPINOUT_LAB_PRODUCT = 'spinout-lab';
export const SPINOUT_LAB_SIGNUP = Object.freeze({
  title: 'Apply to Spin-Out Lab: start by creating your account.',
  context: 'Programme: Spin-Out Lab',
  stages: Object.freeze([
    'Create your account',
    'Confirm your email',
    'Complete your application',
    'Axal VC reviews your membership and sends an agreement',
    'Sign the agreement and your workspace opens',
  ]),
});

/**
 * The heading and the line under it: the chosen plan when one is ready, else the Lab's heading when the sign-up is
 * for it, else the audience's own words. The line under it is always the lane's.
 */
export function registerHeading(lane, selection, product = null) {
  const own = lane && LANE_COPY[lane] ? LANE_COPY[lane] : null;
  const lab = product === SPINOUT_LAB_PRODUCT ? SPINOUT_LAB_SIGNUP.title : null;
  const title = selection?.state === 'ready' ? `Create your account to get ${selection.name}` : lab || own?.title || 'Create Your Account';
  const desc = own?.desc || "Creating an account is free. Your membership is reviewed before your workspace opens. No password to remember — we'll email you a secure link.";
  return { title, desc };
}

/**
 * #6984 (X2): how long a lane chosen on an earlier visit is kept. `gvpn:intent` is `{ lane, ts }`; an entry older than
 * this, or one with no `ts` (written before the timestamp was read), is expired and not used. D8676: a kept lane only
 * pre-selects its answer on the question (`roleEntry`); it never opens a form by itself.
 */
export const INTENT_TTL_MS = 24 * 60 * 60 * 1000;

/** #6984 (X2): who the context line says is signing up, by lane. */
export const LANE_SIGNUP_ROLE = Object.freeze({ founder: 'a founder', investor: 'an investor', lp: 'an LP', partner: 'an operating partner', advisor: 'an advisor' });

/**
 * The one context line above the form: the role, and the plan only when the catalogue read returned it (`state:
 * 'ready'`); a plan that is not offered, or could not be read, is never named here. Null when there is nothing to say.
 */
export function registerContextLine(lane, selection) {
  const role = lane && LANE_SIGNUP_ROLE[lane] ? `You are signing up as ${LANE_SIGNUP_ROLE[lane]}.` : '';
  const plan = selection?.state === 'ready' && selection.name ? `Plan: ${selection.name}, ${selection.interval === 'yearly' ? 'yearly' : 'monthly'}.` : '';
  const line = [role, plan].filter(Boolean).join(' ');
  return line || null;
}

/**
 * D8676 (#8676): a plain /register asks who you are. The five answers, in the canvas's order (RGR-01), with Investor
 * and LP kept apart: `q` is the answer, `n` its short name, `d` the line under it, `who` the chip's words.
 */
export const ROLE_ORDER = Object.freeze(['founder', 'investor', 'lp', 'partner', 'advisor']);
export const ROLE_CHOICES = Object.freeze({
  founder: Object.freeze({ q: 'I’m building a company', n: 'Founder', d: 'Validate, build, raise and grow a venture.', who: 'a founder' }),
  investor: Object.freeze({ q: 'I invest in startups', n: 'Investor', d: 'Angels, syndicates and funds looking at companies.', who: 'an investor' }),
  lp: Object.freeze({ q: 'I’m an LP in an Axal VC fund', n: 'LP', d: 'You’ve committed to an Axal VC fund and follow your commitment, calls and distributions.', who: 'an LP' }),
  partner: Object.freeze({ q: 'I offer services to founders', n: 'Operating partner', d: 'List your services and take on founder engagements.', who: 'an operating partner' }),
  advisor: Object.freeze({ q: 'I advise founders', n: 'Advisor', d: 'Office hours and one-off sessions with founders.', who: 'an advisor' }),
});

export const ROLE_QUESTION = Object.freeze({
  title: 'What brings you to Axal VC?',
  legend: 'Your role',
  fresh: 'Your role decides which membership review and agreement you get. You can change it before you send anything.',
  remembered: (lane) => `Earlier on this device you chose ${ROLE_CHOICES[lane].n}. Continue, or choose another role before you sign up.`,
  none: 'Choose the role you’re signing up for.',
  continue: (lane) => (lane && ROLE_CHOICES[lane] ? `Continue as ${ROLE_CHOICES[lane].who}` : 'Continue'),
  changed: (lane, kept) => `Role changed to ${ROLE_CHOICES[lane].n === 'LP' ? 'LP' : ROLE_CHOICES[lane].n.toLowerCase()}.${kept ? ' Your name and email are kept.' : ''}`,
  lpAlternative: 'Not an LP in an Axal VC fund?',
  lpAlternativeAction: 'Create an investor account instead',
});

/** The one short line under a form's heading (RGR-11); the long lane copy and the steps sit in the disclosure. */
export const FORM_SHORT = 'Free. We email you a link to finish. No password.';
export const LANE_SHORT = Object.freeze({ lp: `Track commitments, calls and distributions. ${FORM_SHORT}` });

/** "3 hours ago" for the remembered tag. Under a minute is "just now"; the memory itself expires at 24 hours. */
export function chosenAgo(ts, now = Date.now()) {
  const mins = Math.floor(Math.max(0, now - ts) / 60_000);
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins} minute${mins === 1 ? '' : 's'} ago`;
  const hours = Math.floor(mins / 60);
  return `${hours} hour${hours === 1 ? '' : 's'} ago`;
}

/**
 * D8676 (#8676): what /register shows for this address. A valid `?lane=` is the form for that role, and it replaces
 * the remembered role (the link wins with no prompt, owner Q4 A). Anything else is the question: a role remembered on
 * this device under 24 hours is pre-selected and must be confirmed (Q1 A); an unknown lane, an expired or unreadable
 * memory asks with nothing selected.
 */
export function roleEntry(search, saved, now = Date.now()) {
  const raw = new URLSearchParams(String(search || '').replace(/^\?/, '')).get('lane');
  if (raw && LANES.includes(raw)) return { step: 'form', lane: raw, remembered: null };
  if (raw) return { step: 'question', lane: null, remembered: null };
  const ts = saved && typeof saved === 'object' ? saved.ts : null;
  const fresh = typeof ts === 'number' && Number.isFinite(ts) && ts <= now && now - ts < INTENT_TTL_MS;
  const remembered = fresh && LANES.includes(saved.lane) ? { lane: saved.lane, ago: chosenAgo(ts, now) } : null;
  return { step: 'question', lane: null, remembered };
}

/** The plan family a lane buys in. An LP buys none, so a plan never follows an LP (owner Q3 A). */
const PLAN_FAMILY = Object.freeze({ founder: 'founder', investor: 'investor', partner: 'partner', advisor: 'advisor', lp: null });

/** True when a pricing plan key (`founder:growth`) belongs to the lane's own family. */
export function planFitsLane(planKey, lane) {
  const family = String(planKey || '').split(':')[0];
  return !!lane && !!PLAN_FAMILY[lane] && family === PLAN_FAMILY[lane];
}

/**
 * The address for a role's form, keeping every other parameter (next, product, email, ref) and dropping a plan chosen
 * for another role, so Advisor Pro never follows an LP (Q3 A). `null` for the question itself.
 */
export function registerSearchFor(search, lane) {
  const q = new URLSearchParams(String(search || '').replace(/^\?/, ''));
  q.delete('lane');
  if (lane) {
    if (q.get('plan') && !planFitsLane(q.get('plan'), lane)) { q.delete('plan'); q.delete('interval'); }
    const rest = q.toString();
    return `?lane=${encodeURIComponent(lane)}${rest ? `&${rest}` : ''}`;
  }
  const rest = q.toString();
  return rest ? `?${rest}` : '';
}
