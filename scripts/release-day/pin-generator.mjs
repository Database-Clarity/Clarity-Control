// Loaded with `node --import` by refresh.mjs, so the existing data scripts run unchanged: their
// generator branch address reads the one revision in GENERATOR_REVISION, and Bungie's manifest
// address is asked again when a server refuses it (it does at times for calls without an API key).
const revision = process.env.GENERATOR_REVISION;
if (!/^[0-9a-f]{40}$/.test(revision ?? '')) throw new Error('GENERATOR_REVISION is not a commit');

export const manifestUrl = 'https://www.bungie.net/Platform/Destiny2/Manifest/';
const branch = '/Database-Clarity/Description-data-generator/v2/';
const original = globalThis.fetch;

globalThis.fetch = async (input, init) => {
  const url = input instanceof Request ? input.url : String(input);
  if (url.includes(branch))
    return original(url.replace(branch, branch.replace('v2', revision)), init);
  let response = await original(input, init);
  for (let attempt = 1; url === manifestUrl && !response.ok && attempt < 5; attempt++)
    response = await original(input, init);
  return response;
};
