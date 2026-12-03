// Randomized model test for src/client/projection.js. One simulated instructor makes random edits
// and structural changes in their composed editor; a "server" applies the resulting per-document
// changes in version order (like doc-store.applyToState); students with their OWN variant
// selections (and answers) apply what the server relays. After every step, everyone's composed text
// must equal compose(server documents, their selection).
//
// On failure the message includes the seed and the step log. Re-run one seed with
//   PROJECTION_SEED=1234 node --test test/unit/projection-fuzz.test.js
import { test } from "node:test";
import assert from "node:assert/strict";
import { ChangeSet, Text } from "@codemirror/state";
import {
  ANSWER_KEY,
  makeProjection,
  compose,
  regions,
  splitComposedChanges,
  applyFileChanges,
  applyVariantChanges,
  selectVariant,
  addVariant,
  removeVariant,
  createBlock,
  dissolveBlock,
  addBlock,
  removeBlock,
  checkInvariants,
  getBlock,
} from "../../src/client/projection.js";

const SEEDS = process.env.PROJECTION_SEED ? [Number(process.env.PROJECTION_SEED)] : Array.from({ length: 300 }, (_, i) => i + 1);
const STEPS = 120;
const STUDENTS = 4;

// mulberry32
function rng(seed) {
  let a = seed >>> 0;
  const next = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const int = (n) => Math.floor(next() * n);
  return { next, int, pick: (arr) => arr[int(arr.length)] };
}

function randomText(r, max = 6) {
  const chars = "ab :\n\n ";
  let s = "";
  for (let i = r.int(max + 1); i > 0; i--) s += chars[r.int(chars.length)];
  return s;
}

// 1-3 non-overlapping random changes on a doc of length `len`.
function randomChanges(r, len) {
  const n = 1 + r.int(3);
  const points = Array.from({ length: n * 2 }, () => r.int(len + 1)).sort((a, b) => a - b);
  const specs = [];
  for (let i = 0; i < n; i++) {
    const from = points[2 * i];
    const to = r.next() < 0.5 ? from : points[2 * i + 1];
    specs.push({ from, to, insert: r.next() < 0.3 && to > from ? "" : randomText(r) });
  }
  return ChangeSet.of(specs, len);
}

class Server {
  constructor(file) {
    this.docs = new Map([["file", { text: Text.of(file.split("\n")), version: 0 }]]);
  }
  create(key, text) {
    this.docs.set(key, { text, version: 1 });
  }
  apply(key, cs) {
    const doc = this.docs.get(key);
    assert.ok(doc, `server has no doc ${key}`);
    assert.equal(cs.length, doc.text.length, `change for ${key} doesn't fit the server's doc`);
    doc.text = cs.apply(doc.text);
    doc.version++;
  }
}

function runSeed(seed) {
  const r = rng(seed);
  const log = [];
  const initial = "def f(x):\n    return x\n\nprint(f(1))\n";
  const server = new Server(initial);
  const inst = { proj: makeProjection(initial), doc: Text.of(initial.split("\n")) };
  const students = Array.from({ length: STUDENTS }, () => ({ proj: makeProjection(initial), doc: Text.of(initial.split("\n")) }));
  let nextBlockId = 1;
  let nextVariantId = 100;

  const relayFile = (cs) => {
    for (const s of students) {
      const { projection, changes } = applyFileChanges(s.proj, cs);
      s.doc = changes.apply(s.doc);
      s.proj = projection;
    }
  };
  const relayVariant = (id, key, cs) => {
    for (const s of students) {
      const { projection, changes } = applyVariantChanges(s.proj, id, key, cs);
      if (changes) s.doc = changes.apply(s.doc);
      s.proj = projection;
    }
  };

  const check = () => {
    const file = server.docs.get("file").text.toString();
    const who = [["instructor", inst], ...students.map((s, i) => [`student ${i}`, s])];
    for (const [name, c] of who) {
      assert.equal(checkInvariants(c.proj), null, `${name}: invariant`);
      assert.equal(c.doc.toString(), compose(c.proj).toString(), `${name}: editor text != compose(projection)`);
      assert.equal(c.proj.file.toString(), file, `${name}: file differs from server`);
      for (const b of c.proj.blocks) {
        for (const [key, text] of b.variants) {
          if (key === ANSWER_KEY) continue;
          assert.equal(text.toString(), server.docs.get(`v${key}`).text.toString(), `${name}: variant ${key} differs from server`);
        }
      }
    }
    assert.deepEqual(
      students.map((s) => s.proj.blocks.map((b) => [b.id, b.anchor])),
      students.map(() => inst.proj.blocks.map((b) => [b.id, b.anchor])),
      "block anchors agree",
    );
  };

  for (let step = 0; step < STEPS; step++) {
    const roll = r.next();
    try {
      if (roll < 0.4) {
        // Instructor types/deletes somewhere (possibly several places at once).
        const cs = randomChanges(r, inst.doc.length);
        const split = splitComposedChanges(inst.proj, cs);
        log.push(`edit ${JSON.stringify(cs.toJSON())}${split ? "" : " (rejected)"}`);
        if (!split) continue;
        inst.doc = cs.apply(inst.doc);
        inst.proj = split.projection;
        if (split.file) {
          server.apply("file", split.file);
          relayFile(split.file);
        }
        for (const v of split.variants) {
          server.apply(`v${v.key}`, v.changes);
          relayVariant(v.id, v.key, v.changes);
        }
      } else if (roll < 0.5) {
        // Someone switches variant.
        const who = r.next() < 0.4 ? inst : r.pick(students);
        const block = who.proj.blocks.length ? r.pick(who.proj.blocks) : null;
        if (!block) continue;
        const key = r.pick([...block.variants.keys()]);
        log.push(`${who === inst ? "instructor" : `student ${students.indexOf(who)}`} selects ${key} in block ${block.id}`);
        const { projection, changes } = selectVariant(who.proj, block.id, key);
        who.doc = changes.apply(who.doc);
        who.proj = projection;
      } else if (roll < 0.6) {
        // Instructor creates a block over some lines.
        const a = r.int(inst.doc.length + 1);
        const b = Math.min(inst.doc.length, a + r.int(20));
        const id = nextBlockId++;
        const key = nextVariantId++;
        const created = createBlock(inst.proj, { id, key, from: a, to: b });
        log.push(`create block ${id} (v${key}) over ${a}-${b}${created ? "" : " (overlaps)"}`);
        if (!created) continue;
        inst.doc = created.changes.apply(inst.doc);
        inst.proj = created.projection;
        server.apply("file", created.fileChanges);
        server.create(`v${key}`, created.variantText);
        relayFile(created.fileChanges);
        for (const s of students) {
          const { projection, changes } = addBlock(s.proj, { id, anchor: created.anchor, variants: [[key, created.variantText]], selected: key });
          s.doc = changes.apply(s.doc);
          s.proj = projection;
        }
      } else if (roll < 0.66) {
        // Instructor dissolves a block (into a random variant).
        if (!inst.proj.blocks.length) continue;
        const block = r.pick(inst.proj.blocks);
        const key = r.pick([...block.variants.keys()]);
        log.push(`dissolve block ${block.id} into v${key}`);
        const dissolved = dissolveBlock(inst.proj, block.id, key);
        inst.doc = dissolved.changes.apply(inst.doc);
        inst.proj = dissolved.projection;
        server.apply("file", dissolved.fileChanges);
        for (const s of students) {
          const removed = removeBlock(s.proj, block.id);
          s.doc = removed.changes.apply(s.doc);
          s.proj = removed.projection;
        }
        relayFile(dissolved.fileChanges);
      } else if (roll < 0.74) {
        // Instructor adds a variant (sometimes seeded with code, like "add student answer as variant").
        if (!inst.proj.blocks.length) continue;
        const block = r.pick(inst.proj.blocks);
        const key = nextVariantId++;
        const text = Text.of(randomText(r, 12).split("\n"));
        log.push(`add variant ${key} to block ${block.id}`);
        server.create(`v${key}`, text);
        inst.proj = addVariant(inst.proj, block.id, key, text);
        for (const s of students) s.proj = addVariant(s.proj, block.id, key, text);
        if (r.next() < 0.5) {
          const { projection, changes } = selectVariant(inst.proj, block.id, key);
          inst.doc = changes.apply(inst.doc);
          inst.proj = projection;
        }
      } else if (roll < 0.79) {
        // Instructor deletes a variant (never the last one).
        if (!inst.proj.blocks.length) continue;
        const block = r.pick(inst.proj.blocks);
        const keys = [...block.variants.keys()];
        if (keys.length < 2) continue;
        const key = r.pick(keys);
        const fallback = keys.find((k) => k !== key);
        log.push(`delete variant ${key} of block ${block.id}`);
        const result = removeVariant(inst.proj, block.id, key, fallback);
        inst.doc = result.changes.apply(inst.doc);
        inst.proj = result.projection;
        for (const s of students) {
          const sb = getBlock(s.proj, block.id);
          const sFallback = [...sb.variants.keys()].find((k) => k !== key);
          const res = removeVariant(s.proj, block.id, key, sFallback);
          s.doc = res.changes.apply(s.doc);
          s.proj = res.projection;
        }
      } else {
        // A student opens / types in their own answer.
        const s = r.pick(students);
        if (!s.proj.blocks.length) continue;
        const block = r.pick(s.proj.blocks);
        if (!block.variants.has(ANSWER_KEY)) {
          log.push(`student ${students.indexOf(s)} opens an answer in block ${block.id}`);
          s.proj = addVariant(s.proj, block.id, ANSWER_KEY, block.variants.get(block.selected));
          const { projection, changes } = selectVariant(s.proj, block.id, ANSWER_KEY);
          s.doc = changes.apply(s.doc);
          s.proj = projection;
          continue;
        }
        if (block.selected !== ANSWER_KEY) continue;
        const region = regions(s.proj).find((x) => x.id === block.id);
        const from = region.from + r.int(region.to - region.from + 1);
        const to = Math.min(region.to, from + r.int(3));
        const cs = ChangeSet.of([{ from, to, insert: randomText(r) }], s.doc.length);
        if (cs.empty) continue;
        log.push(`student ${students.indexOf(s)} types in their answer: ${JSON.stringify(cs.toJSON())}`);
        const split = splitComposedChanges(s.proj, cs);
        assert.ok(split, "an edit inside the answer region is allowed");
        assert.equal(split.file, null, "an answer edit never changes the file");
        assert.deepEqual(split.variants.map((v) => v.key), [ANSWER_KEY]);
        s.doc = cs.apply(s.doc);
        s.proj = split.projection;
      }
      check();
    } catch (err) {
      throw new Error(`seed ${seed}, step ${step}: ${err.message}\nsteps:\n  ${log.join("\n  ")}`, { cause: err });
    }
  }
}

test(`random instructor/student sessions stay consistent (${SEEDS.length} seeds x ${STEPS} steps)`, () => {
  for (const seed of SEEDS) runSeed(seed);
});
