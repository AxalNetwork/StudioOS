/**
 * D7837: a stand-in model's answer to the class question (`classifyPrompt`), for tests that are about something else.
 * Each company listed is classed from its own first page: `direct`, or what `classes` says for its name. Returns null
 * for any other prompt.
 */
export function classifyReply(input, classes = {}) {
  const [system, user] = [0, 1].map((i) => String(input?.messages?.[i]?.content ?? ''));
  if (!system.includes('You classify companies as competitors')) return null;
  const items = [...user.matchAll(/^Company (\d+): (.*)\n\[(\d+)\]/gm)].map(([, company, name, page]) => ({
    company: Number(company), class: classes[name] ?? 'direct', reasons: [{ text: `${name} sells to the same customer.`, sources: [Number(page)] }], criteria: [],
  }));
  return { response: JSON.stringify(items) };
}
