// pet_ai.js
// Usage: await PetAI.init('/pet_ai.json'); const reply = await PetAI.respond('play with me');

const PetAI = (function () {
  // small Levenshtein distance for fuzzy matching
  function levenshtein(a, b) {
    if (!a.length) return b.length;
    if (!b.length) return a.length;
    const matrix = Array.from({ length: b.length + 1 }, (_, i) => [i]);
    for (let j = 0; j <= a.length; j++) matrix[0][j] = j;
    for (let i = 1; i <= b.length; i++) {
      for (let j = 1; j <= a.length; j++) {
        matrix[i][j] =
          b[i - 1] === a[j - 1]
            ? matrix[i - 1][j - 1]
            : Math.min(
                matrix[i - 1][j - 1] + 1,
                matrix[i][j - 1] + 1,
                matrix[i - 1][j] + 1,
              );
      }
    }
    return matrix[b.length][a.length];
  }

  function normalize(s) {
    return (s || "")
      .toLowerCase()
      .replace(/[^a-z0-9\s]/g, "")
      .trim();
  }

  // compute simple keyword overlap score
  function scoreExample(input, example) {
    const inNorm = normalize(input);
    const exNorm = normalize(example);
    if (!exNorm) return 0;
    if (inNorm === exNorm) return 1.0;
    const lev = levenshtein(inNorm, exNorm);
    const maxLen = Math.max(inNorm.length, exNorm.length, 1);
    const levScore = 1 - lev / maxLen; // 0..1
    // also compute token overlap
    const inTokens = new Set(inNorm.split(/\s+/));
    const exTokens = new Set(exNorm.split(/\s+/));
    let overlap = 0;
    exTokens.forEach((t) => {
      if (inTokens.has(t)) overlap++;
    });
    const overlapScore = overlap / Math.max(exTokens.size, 1);
    // weighted
    return Math.max(levScore * 0.6 + overlapScore * 0.4, 0);
  }

  // choose best intent
  function findBestIntent(db, input) {
    let best = { intent: null, score: 0, example: null };
    for (const intent of db.intents) {
      for (const ex of intent.examples) {
        const s = scoreExample(input, ex);
        if (s > best.score) best = { intent, score: s, example: ex };
      }
    }
    return best;
  }

  // pick a response template and fill tokens
  function fillTemplate(template, ctx = {}) {
    return template.replace(/\{(\w+)\}/g, (_, key) =>
      ctx[key] !== undefined ? ctx[key] : `{${key}}`,
    );
  }

  // persistence helpers
  function saveDB(key, db) {
    try {
      localStorage.setItem(key, JSON.stringify(db));
    } catch (e) {}
  }
  function loadDB(key) {
    try {
      const raw = localStorage.getItem(key);
      return raw ? JSON.parse(raw) : null;
    } catch (e) {
      return null;
    }
  }

  // public API
  const API = {
    db: null,
    dbKey: "pet_ai_db_v1",
    async init(jsonPathOrObject) {
      // load from localStorage first
      const persisted = loadDB(this.dbKey);
      if (persisted) {
        this.db = persisted;
        return this.db;
      }
      if (typeof jsonPathOrObject === "string") {
        const res = await fetch(jsonPathOrObject, { cache: "no-store" });
        this.db = await res.json();
      } else {
        this.db = JSON.parse(JSON.stringify(jsonPathOrObject)); // clone
      }
      saveDB(this.dbKey, this.db);
      return this.db;
    },

    // respond returns structured object:
    // { text, intentId, action: {type,...} | null, memoryUpdate: string | null }
    async respond(input, opts = {}) {
      if (!this.db) throw new Error("PetAI not initialized");
      const inText = (input || "").trim();
      if (!inText)
        return {
          text: "Say something and I'll reply!",
          intentId: null,
          action: null,
          memoryUpdate: null,
        };

      // quick exact match for commands like "feed", "play"
      const quick = inText.toLowerCase();
      if (quick === "feed" || quick === "give food" || quick === "treat") {
        const intent = this.db.intents.find((i) => i.id === "feed_request");
        const tpl =
          intent.responses[Math.floor(Math.random() * intent.responses.length)];
        const ctx = {
          hunger: intent.action?.hunger || 10,
          xp: intent.action?.xp || 5,
        };
        const text = fillTemplate(tpl, ctx);
        // update memory and persist
        const mem = `User fed ${this.db.meta.name} (+${ctx.hunger})`;
        this.db.memory.unshift(mem);
        saveDB(this.dbKey, this.db);
        return {
          text,
          intentId: intent.id,
          action: intent.action || null,
          memoryUpdate: mem,
        };
      }

      // find best intent
      const best = findBestIntent(this.db, inText);
      // threshold for confident match
      const THRESH = 0.45;
      let chosenIntent = best.intent;
      if (!chosenIntent || best.score < THRESH) {
        chosenIntent = this.db.intents.find((i) => i.id === "fallback");
      }

      // if intent requires input (rename), handle specially
      if (chosenIntent.requires_input) {
        // return a prompt and mark that next user message should be treated as rename
        return {
          text: chosenIntent.responses[0],
          intentId: chosenIntent.id,
          action: null,
          memoryUpdate: null,
          expects: "rename",
        };
      }

      // pick response template
      const tpl =
        chosenIntent.responses[
          Math.floor(Math.random() * chosenIntent.responses.length)
        ];
      // build context for template tokens
      const ctx = {};
      if (chosenIntent.action) {
        if (chosenIntent.action.type === "feed") {
          ctx.hunger = chosenIntent.action.hunger;
          ctx.xp = chosenIntent.action.xp;
        }
        if (chosenIntent.action.type === "play") {
          ctx.happiness = chosenIntent.action.happiness;
          ctx.xp = chosenIntent.action.xp;
        }
      }
      // mood token: derive from memory or random friendly mood
      ctx.mood = Math.random() > 0.5 ? "happy" : "curious";

      const text = fillTemplate(tpl, ctx);

      // update memory if action present
      let mem = null;
      if (chosenIntent.action) {
        mem = `Auto-action ${chosenIntent.action.type} applied (+${chosenIntent.action.xp || 0} XP)`;
        this.db.memory.unshift(mem);
        saveDB(this.dbKey, this.db);
      }

      return {
        text,
        intentId: chosenIntent.id,
        action: chosenIntent.action || null,
        memoryUpdate: mem,
      };
    },

    // handle follow-up rename input
    async handleRename(newName) {
      if (!this.db) throw new Error("PetAI not initialized");
      const old = this.db.meta.name;
      this.db.meta.name = newName.trim();
      const mem = `Renamed ${old} -> ${this.db.meta.name}`;
      this.db.memory.unshift(mem);
      saveDB(this.dbKey, this.db);
      return {
        text: `Nice to meet you — I'm ${this.db.meta.name} now!`,
        memoryUpdate: mem,
      };
    },

    // expose memory and DB for UI
    getMemory(limit = 20) {
      return this.db && this.db.memory ? this.db.memory.slice(0, limit) : [];
    },

    // allow programmatic update (e.g., add new intent)
    addMemory(text) {
      if (!this.db) return;
      this.db.memory.unshift(text);
      saveDB(this.dbKey, this.db);
    },
  };

  return API;
})();
<script src="pet_ai.js"></script>;
