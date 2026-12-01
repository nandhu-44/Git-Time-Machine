import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { listenAgain } from "../src/listen-again.js";

const listenOn = (srv, port) => new Promise((resolve) => srv.listen(port, "127.0.0.1", () => resolve(srv.address().port)));

test("listenAgain waits for the same port to be released instead of moving to another", async () => {
  const blocker = http.createServer();
  const port = await listenOn(blocker, 0);
  setTimeout(() => blocker.close(), 150);
  const srv = http.createServer();
  try {
    assert.equal(await listenAgain(srv, port, "127.0.0.1", { tries: 20, delay: 50 }), port);
  } finally {
    srv.close();
  }
});

test("listenAgain gives up with EADDRINUSE when the port stays taken", async () => {
  const blocker = http.createServer();
  const port = await listenOn(blocker, 0);
  const srv = http.createServer();
  try {
    await assert.rejects(listenAgain(srv, port, "127.0.0.1", { tries: 3, delay: 10 }), { code: "EADDRINUSE" });
    // The same server can still listen once the port is free (what pressing r again does).
    await new Promise((r) => blocker.close(r));
    assert.equal(await listenAgain(srv, port, "127.0.0.1", { tries: 3, delay: 10 }), port);
  } finally {
    srv.close();
  }
});
