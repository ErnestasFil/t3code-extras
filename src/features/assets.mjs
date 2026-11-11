// Where T3 Code keeps its files inside app.asar, and how features find theirs.
// Chunk file names carry a content hash that changes in every build, so files are found by content.
export const CLIENT_ASSETS = "apps/server/dist/client/assets";
export const SERVER_DIST = "apps/server/dist";

// The one web client chunk whose source passes `test`; throws when there are none or several.
export function findClientChunk(archive, description, test) {
  const hits = archive.findScripts(CLIENT_ASSETS, test);
  if (hits.length !== 1) throw new Error(`${description} found in ${hits.length} chunks (need 1)`);
  return hits[0];
}
