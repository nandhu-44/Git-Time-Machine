// Finding the function around some lines (src/public/js/functions.js), for "History of name()".

import { test } from "node:test";
import assert from "node:assert/strict";
import { enclosingFunction } from "../src/public/js/functions.js";

const samples = {
  "a.ts": `import x from "y";

export async function load(path: string): Promise<void> {
  const text = "a { brace in a string";
  // a } brace in a comment
  if (text) {
    return;
  }
}

export class Server {
  private watchers = new Map();

  constructor(private root: string) {
    this.root = root;
  }

  async listen(port: number): Promise<number> {
    const onFileChange = async (file: string) => {
      file = normalize(file);
      await reload(file);
    };
    watcher.on("change", onFileChange);
    return port;
  }

  handle = (e) => {
    console.log(e);
  };

  compute(
    a: number,
    b: number,
  ): number {
    return a + b;
  }
}

const double = (n) => n * 2;
doSomething(a, {
  key: 1,
});
module.exports.helper = function (x) {
  return x;
};
`,
  "a.py": `import os

class Repo:
    """Docs."""

    def __init__(self, root):
        self.root = root

    @property
    def name(
        self,
        full=False,
    ):
        if full:
            return self.root

        return os.path.basename(self.root)

def main():
    def inner():
        pass
    inner()
`,
  "a.go": `package main

type Server struct {
	root string
}

func (s *Server) Listen(port int) error {
	if port == 0 {
		return nil
	}
	return serve(s, '{')
}
`,
  "a.rs": `impl Server {
    pub async fn listen(&self, port: u16) -> Result<(), Error> {
        let c = '{';
        Ok(())
    }
}

fn longest<'a>(x: &'a str) -> &'a str {
    x
}
`,
  "A.java": `public class Repo {
    public List<String> lines(int start) throws IOException {
        if (start < 0) {
            return null;
        }
        return read(start);
    }
}
`,
  "a.c": `#include <stdio.h>

static int
add(int a, int b)
{
    return a + b;
}

int main(void) {
    printf("{\\n");
    return add(1, 2);
}
`,
  "a.rb": `class Repo
  def lines(start)
    if start < 0
      return nil
    end
    read(start)
  end
end
`,
  "a.sh": `#!/bin/sh
greet() {
  echo "hi {"
}
`,
};

/** What's found around line n of a sample, as "label start-end", or null. */
const at = (file, n, end = n) => {
  const f = enclosingFunction(samples[file].split("\n"), file, n, end);
  return f && `${f.label} ${f.start}-${f.end}`;
};

test("JavaScript and TypeScript: functions, methods, arrow functions and classes", () => {
  assert.equal(at("a.ts", 4), "load() 3-9", "braces in strings and comments don't count");
  assert.equal(at("a.ts", 7), "load() 3-9");
  assert.equal(at("a.ts", 15), "constructor() 14-16");
  assert.equal(at("a.ts", 20), "onFileChange() 19-22", "the innermost function wins");
  assert.equal(at("a.ts", 24), "listen() 18-25");
  assert.equal(at("a.ts", 29), "handle() 27-29", "a class field holding an arrow function");
  assert.equal(at("a.ts", 35), "compute() 31-36", "parameters on their own lines");
  assert.equal(at("a.ts", 43), "helper() 43-45", "module.exports.helper = function");
  assert.equal(at("a.ts", 12), "class Server 11-37", "a class field: the class");
  assert.equal(at("a.ts", 39), "double() 39-39", "an arrow function on one line");
});

test("calls and statements aren't mistaken for functions", () => {
  assert.equal(at("a.ts", 40), null, "a call with an object literal");
  assert.equal(at("a.ts", 41), null);
  assert.equal(at("a.ts", 1), null, "outside any function");
});

test("the header line itself, and lines spanning two functions", () => {
  assert.equal(at("a.ts", 18), "listen() 18-25");
  assert.equal(at("a.ts", 20, 24), "listen() 18-25", "lines in a function and around it: the outer one");
  assert.equal(at("a.ts", 15, 20), "class Server 11-37", "lines in two methods: their class");
  assert.equal(at("a.ts", 7, 15), null, "lines in two top-level things: nothing holds both");
});

test("Python: def and class end where the indentation does", () => {
  assert.equal(at("a.py", 7), "__init__() 6-7");
  assert.equal(at("a.py", 15), "name() 10-17", "a header over several lines, and a blank line inside");
  assert.equal(at("a.py", 17), "name() 10-17");
  assert.equal(at("a.py", 4), "class Repo 3-17");
  assert.equal(at("a.py", 21), "inner() 20-21");
});

test("Go, Rust, Java, C, Ruby and shell", () => {
  assert.equal(at("a.go", 9), "Listen() 7-12", "a method with a receiver");
  assert.equal(at("a.go", 11), "Listen() 7-12", "a rune holding a brace");
  assert.equal(at("a.go", 4), "class Server 3-5");
  assert.equal(at("a.rs", 3), "listen() 2-5", "a char holding a brace");
  assert.equal(at("a.rs", 9), "longest() 8-10", "lifetimes aren't strings");
  assert.equal(at("A.java", 4), "lines() 2-7");
  assert.equal(at("A.java", 6), "lines() 2-7");
  assert.equal(at("a.c", 6), "add() 4-7", "GNU style, with the return type on the line above");
  assert.equal(at("a.c", 10), "main() 9-12");
  assert.equal(at("a.rb", 4), "lines() 2-7", "def ... end");
  assert.equal(at("a.sh", 3), "greet() 2-4");
});

test("files in other languages, or without one, have no functions to find", () => {
  assert.equal(enclosingFunction(["{", "  \"a\": 1", "}"], "package.json", 2), null);
  assert.equal(enclosingFunction(["# Title", "text"], "README.md", 2), null);
  assert.equal(enclosingFunction(["x"], "", 1), null);
});

test("multi-line JS template literals with braces don't close the function early", () => {
  const lines = [
    "function render() {",
    "  const tpl = `",
    "    } \\` not the end",
    "  `;",
    "  return tpl;",
    "}",
  ];
  const fn = enclosingFunction(lines, "render.js", 5);
  assert.deepEqual(fn && `${fn.label} ${fn.start}-${fn.end}`, "render() 1-6");
});

test("Python triple-quoted strings with flush-left lines don't end the function early", () => {
  const lines = [
    "def query():",
    '    sql = """',
    "SELECT *",
    "FROM commits",
    '"""',
    "    note = '\"\"\"' # \"\"\" not a multi-line string",
    "    return sql + note",
    "",
    "def after():",
    "    return 1",
  ];
  const fn = enclosingFunction(lines, "db.py", 7);
  assert.deepEqual(fn && `${fn.label} ${fn.start}-${fn.end}`, "query() 1-7");
  const next = enclosingFunction(lines, "db.py", 10);
  assert.deepEqual(next && `${next.label} ${next.start}-${next.end}`, "after() 9-10");
});

test("very long minified lines are skipped without stalling", () => {
  const hugeJs = `const f = (${"a,".repeat(2000)}b) => {${"x();".repeat(5000)}}`;
  const hugeC = `${"int ".repeat(2000)}foo(void)`;
  const t0 = performance.now();
  assert.equal(enclosingFunction([hugeJs], "bundle.min.js", 1), null);
  assert.equal(enclosingFunction([hugeC, "{", "  return 0;", "}"], "big.c", 3), null);
  assert.ok(performance.now() - t0 < 200, "long lines should be skipped immediately");
});

