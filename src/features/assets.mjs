// Where T3 Code keeps its files inside app.asar, and how features find theirs.
// Chunk file names carry a content hash that changes in every build, so files are found by content.
import { agree } from "./lookups.mjs";

export const CLIENT_ASSETS = "apps/server/dist/client/assets";
export const SERVER_DIST = "apps/server/dist";

// The one web client chunk whose source passes `test`; throws when there are none or several.
export function findClientChunk(archive, description, test) {
  const hits = archive.findScripts(CLIENT_ASSETS, test);
  if (hits.length !== 1) throw new Error(`${description} found in ${hits.length} chunks (need 1)`);
  return hits[0];
}

// The same by several clues (see `agree` in lookups.mjs): { "the clue, in words": test(source) }. A test
// may also name another chunk (its file name): the one its source loads.
export function findChunkByClues(archive, description, clues, notes) {
  const hits = [];
  // Every script passes, so the files come back in the order of `hits`; each is read once.
  const files = archive.findScripts(CLIENT_ASSETS, (source) => {
    hits.push(Object.values(clues).map((test) => test(source)));
    return true;
  });
  const nameOf = (file) => file.split("/").at(-1);
  const places = Object.keys(clues).map((clue, i) => [
    clue,
    files.flatMap((file, at) => (hits[at][i] === true ? [nameOf(file)] : hits[at][i] ? [hits[at][i]] : [])),
  ]);
  const name = agree(description, Object.fromEntries(places), notes);
  const found = files.find((file) => nameOf(file) === name);
  if (!found) throw new Error(`locate: ${description} is ${name}, which isn't there`);
  return found;
}
