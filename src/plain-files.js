// Reads files of a project folder, which may come from anyone. Only plain files, only up to a size, and
// never one that would make T3 Code's main process wait (a pipe) or that touches a device.
//
// It runs in the main process (its source is injected with Function.prototype.toString), so it must be
// self-contained: everything comes in through `require`.
export function createPlainFiles(require) {
  const fs = require("node:fs");
  const path = require("node:path");

  // Its message goes after the file's name: "worky.json " + "is a folder, not a file".
  const refuse = (message) => Object.assign(new Error(message), { code: "NOT_PLAIN" });
  function plain(stat, max) {
    if (stat.isDirectory()) throw refuse("is a folder, not a file");
    if (!stat.isFile()) throw refuse("isn't a plain file, so it isn't read");
    if (stat.size > max) throw refuse(`is larger than ${max / 1024 / 1024} MB, so it isn't read`);
  }

  // The file's text. `max`: bytes. `inside`: a folder that a link may not lead out of.
  // Throws what `fs` throws, or a NOT_PLAIN error.
  function read(file, { max, inside = null }) {
    const real = fs.realpathSync.native(file);
    if (inside !== null) {
      const from = path.relative(fs.realpathSync.native(inside), real);
      if (from.split(path.sep)[0] === ".." || path.isAbsolute(from))
        throw refuse("is a link to a file outside the project, so it isn't read");
    }
    // Before it is opened: opening alone can do something to a device.
    plain(fs.statSync(real), max);
    // It may have been swapped since. NONBLOCK: opening a pipe doesn't wait for its other end.
    const { O_RDONLY, O_NONBLOCK, O_NOFOLLOW } = fs.constants;
    const fd = fs.openSync(real, O_RDONLY | O_NONBLOCK | O_NOFOLLOW);
    try {
      const stat = fs.fstatSync(fd);
      plain(stat, max);
      const bytes = Buffer.alloc(stat.size);
      let length = 0;
      while (length < bytes.length) {
        const more = fs.readSync(fd, bytes, length, bytes.length - length, null);
        if (!more) break;
        length += more;
      }
      return bytes.toString("utf8", 0, length);
    } finally {
      fs.closeSync(fd);
    }
  }

  // Is `file` itself a plain file (not a link to one)? Null when nothing is there.
  function isPlain(file) {
    try {
      return fs.lstatSync(file).isFile();
    } catch (error) {
      if (error.code === "ENOENT" || error.code === "ENOTDIR") return null;
      throw error;
    }
  }

  return { read, isPlain };
}
