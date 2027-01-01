/**
 * D7512 (#7512): the names of the models a page's own "with Eadwyn" control is priced on, for its confirmation line.
 *
 * `railModels.js` holds every model's name, and the rail draws from it. A page that has a control but no rail cannot
 * import that table cheaply: the bundler then splits it out of the rail's chunk and names it in the entry's preload
 * list of every page with a rail (0.9 KiB raw of a 710 KiB budget). So the few names a control needs are repeated
 * here, and `call_eadwyn_7512.test.mjs` fails when one differs from the rail's table or a control's model is missing.
 */
const NAMES = {
  '@cf/meta/llama-3.3-70b-instruct-fp8-fast': 'Llama 3.3 70B Fast',
  '@cf/meta/llama-3.1-8b-instruct-fp8': 'Llama 3.1 8B',
  '@cf/meta/llama-3.1-8b-instruct-fp8-fast': 'Llama 3.1 8B Fast',
  '@cf/zai-org/glm-4.7-flash': 'GLM-4.7 Flash',
  '@cf/openai/gpt-oss-120b': 'GPT-OSS 120B',
  '@cf/mistralai/mistral-small-3.1-24b-instruct': 'Mistral Small 3.1 24B',
};

/** The model's name; one not listed reads as its own id's last part, never as nothing. */
export const controlModelName = (id) => (typeof id === 'string' && id ? NAMES[id] || id.split('/').pop() : null);
export const NAMED_MODELS = Object.freeze(Object.keys(NAMES));
