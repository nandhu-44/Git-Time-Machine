// Re-listen on one exact port (used by the CLI's "r" reload). Internal: not in package.json exports.

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * Listen on `port` and nothing else, retrying while it is still in use: the old server's socket can take
 * a moment to be released, or another program can grab the port in the gap. Rejects with the last error.
 */
export async function listenAgain(server, port, host, { tries = 10, delay = 200 } = {}) {
  for (let i = 1; ; i++) {
    try {
      return await new Promise((resolve, reject) => {
        const onError = (err) => {
          server.off("listening", onListening);
          reject(err);
        };
        const onListening = () => {
          server.off("error", onError);
          resolve(server.address().port);
        };
        server.once("error", onError);
        server.once("listening", onListening);
        server.listen(port, host);
      });
    } catch (err) {
      if (err.code !== "EADDRINUSE" || i >= tries) throw err;
      await wait(delay);
    }
  }
}
