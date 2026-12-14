import test from "node:test";
import assert from "node:assert/strict";
import { exportFontsNow, supportsLocalFonts, useFontStore, webSource } from "./fontStore.ts";

/**
 * `spec.md` §62.1 — the web preview's list, through the Local Font Access API.
 * ⚠ The desktop list is filtered in Rust (`src-tauri/src/fonts.rs`); this is the
 * other source, and it must drop the OS's own `.`-families the same way, stay
 * silent until permission is granted or explicitly requested, and keep retries and
 * WebIDL prototype methods (`blob()`) working.
 */

class FakeFontData {
  readonly family: string;
  readonly postscriptName: string;
  readonly style: string;
  private readonly raw: Uint8Array;

  constructor(family: string, style = "Regular", postscriptName = family.replace(/\W/g, ""), raw = new Uint8Array([1, 2, 3])) {
    this.family = family;
    this.postscriptName = postscriptName;
    this.style = style;
    this.raw = raw;
  }

  async blob(): Promise<Blob> {
    return new Blob([this.raw.slice().buffer]);
  }
}

async function withWebEnv(
  setup: {
    win?: Record<string, unknown>;
    permissionsQuery?: (desc: PermissionDescriptor) => Promise<{ state: PermissionState }>;
    omitPermissions?: boolean;
  },
  fn: () => Promise<void> | void,
): Promise<void> {
  const g = globalThis as unknown as { window?: unknown; navigator?: Navigator };
  const hadWindow = Object.prototype.hasOwnProperty.call(g, "window");
  const prevWindow = g.window;
  const nav = g.navigator as unknown as Record<string, unknown>;
  const origPermDesc = Object.getOwnPropertyDescriptor(nav, "permissions");

  g.window = setup.win ?? {};
  if (setup.omitPermissions) {
    Object.defineProperty(nav, "permissions", { value: undefined, configurable: true });
  } else if (setup.permissionsQuery) {
    Object.defineProperty(nav, "permissions", {
      value: { query: setup.permissionsQuery },
      configurable: true,
    });
  }
  useFontStore.getState().setSource(webSource());
  try {
    await fn();
  } finally {
    if (origPermDesc) {
      Object.defineProperty(nav, "permissions", origPermDesc);
    } else {
      delete nav.permissions;
    }
    if (hadWindow) g.window = prevWindow;
    else delete g.window;
    useFontStore.getState().setSource(webSource());
  }
}

test("§62.1: the web preview does not offer the OS's own dot-families", async () => {
  const systemFont = new FakeFontData("System Font", "Regular", ".SFNS-Regular");
  await withWebEnv(
    {
      win: {
        queryLocalFonts: async () => [
          new FakeFontData(".SF NS"),
          new FakeFontData("Helvetica"),
          systemFont,
          new FakeFontData(".LastResort"),
          new FakeFontData("Arial"),
        ],
      },
    },
    async () => {
      const listed = (await webSource().list()).map((f) => f.family);
      assert.ok(listed.length > 0, "the source listed something");
      assert.deepEqual(listed, ["Helvetica", "Arial"]);
    },
  );
});

test("webSource strips quotes and preserves prototype-backed handles for blob()", async () => {
  const payload = new Uint8Array([0x00, 0x01, 0x00, 0x00, 0x42]);
  await withWebEnv(
    {
      win: {
        queryLocalFonts: async () => [new FakeFontData(' "Arial" ', "Bold", "Arial-BoldMT", payload)],
      },
    },
    async () => {
      const faces = await webSource().list();
      assert.equal(faces.length, 1);
      assert.equal(faces[0].family, "Arial");
      assert.equal(faces[0].weight, 700);
      assert.equal(faces[0].italic, false);
      const file = await webSource().file(faces[0]);
      assert.deepEqual(Array.from(file.bytes), Array.from(payload));
      assert.equal(file.postScriptName, "Arial-BoldMT");
    },
  );
});

test("supportsLocalFonts is true only on web when queryLocalFonts is available", async () => {
  await withWebEnv({ win: {} }, () => {
    assert.equal(supportsLocalFonts(), false);
  });
  await withWebEnv({ win: { queryLocalFonts: async () => [] } }, () => {
    assert.equal(supportsLocalFonts(), true);
  });
  await withWebEnv({ win: { queryLocalFonts: async () => [], __TAURI_INTERNALS__: {} } }, () => {
    assert.equal(supportsLocalFonts(), false);
  });
});

test("loadIfGranted never prompts when permission is prompt, denied, rejecting, or absent", async () => {
  let called = 0;
  const queryLocalFonts = async () => {
    called++;
    return [new FakeFontData("Arial")];
  };

  for (const state of ["prompt", "denied"] as const) {
    await withWebEnv({ win: { queryLocalFonts }, permissionsQuery: async () => ({ state }) }, async () => {
      await useFontStore.getState().loadIfGranted();
      assert.equal(called, 0, `must not call queryLocalFonts when state=${state}`);
      assert.equal(useFontStore.getState().status, "idle");
    });
  }

  await withWebEnv(
    {
      win: { queryLocalFonts },
      permissionsQuery: async () => {
        throw new TypeError("unknown permission local-fonts");
      },
    },
    async () => {
      await useFontStore.getState().loadIfGranted();
      assert.equal(called, 0);
      assert.equal(useFontStore.getState().status, "idle");
    },
  );

  await withWebEnv({ win: { queryLocalFonts }, omitPermissions: true }, async () => {
    await useFontStore.getState().loadIfGranted();
    assert.equal(called, 0);
    assert.equal(useFontStore.getState().status, "idle");
  });
});

test("loadIfGranted silently loads faces when granted and powers exportFontsNow", async () => {
  let called = 0;
  const payload = new Uint8Array([10, 20, 30, 40]);
  await withWebEnv(
    {
      win: {
        queryLocalFonts: async () => {
          called++;
          return [new FakeFontData("Inter", "Regular", "Inter-Regular", payload)];
        },
      },
      permissionsQuery: async (desc) => {
        assert.equal((desc as { name: string }).name, "local-fonts");
        return { state: "granted" };
      },
    },
    async () => {
      const exp = await exportFontsNow();
      assert.equal(called, 1);
      assert.equal(useFontStore.getState().status, "ready");
      assert.deepEqual(useFontStore.getState().families.map((f) => f.name), ["Inter"]);
      assert.ok(exp, "exportFontsNow returns ExportFonts once granted");
      const lookedUp = await exp.lookup("Inter", false, false);
      assert.ok(lookedUp);
      assert.deepEqual(Array.from(lookedUp.bytes), Array.from(payload));
      assert.equal(lookedUp.postScriptName, "Inter-Regular");

      await useFontStore.getState().loadIfGranted();
      assert.equal(called, 1, "does not re-query once ready");
    },
  );
});

test("empty-array resolution is treated as unavailable (not ready) and can be retried", async () => {
  let attempt = 0;
  await withWebEnv(
    {
      win: {
        queryLocalFonts: async () => {
          attempt++;
          return attempt === 1 ? [] : [new FakeFontData("Fira Sans")];
        },
      },
    },
    async () => {
      await useFontStore.getState().load();
      assert.equal(useFontStore.getState().status, "unavailable");
      assert.equal(useFontStore.getState().exportFonts(), undefined);
      assert.match(useFontStore.getState().reason ?? "", /Permission/);

      await useFontStore.getState().load();
      assert.equal(attempt, 1, "load() without retry stays unavailable");

      await useFontStore.getState().load({ retry: true });
      assert.equal(attempt, 2);
      assert.equal(useFontStore.getState().status, "ready");
      assert.equal(useFontStore.getState().reason, null);
      assert.deepEqual(useFontStore.getState().families.map((f) => f.name), ["Fira Sans"]);
    },
  );
});

test("rejected queryLocalFonts sets permission message and succeeds on retry", async () => {
  let attempt = 0;
  await withWebEnv(
    {
      win: {
        queryLocalFonts: async () => {
          attempt++;
          if (attempt === 1) throw new Error("NotAllowedError");
          return [new FakeFontData("IBM Plex Sans")];
        },
      },
    },
    async () => {
      await useFontStore.getState().load();
      assert.equal(useFontStore.getState().status, "unavailable");
      assert.match(useFontStore.getState().reason ?? "", /Permission to use your computer's fonts was not given/);

      await useFontStore.getState().load({ retry: true });
      assert.equal(useFontStore.getState().status, "ready");
      assert.equal(useFontStore.getState().reason, null);
      assert.deepEqual(useFontStore.getState().families.map((f) => f.name), ["IBM Plex Sans"]);
    },
  );
});

test("missing window.queryLocalFonts sets non-Chromium browser message", async () => {
  await withWebEnv({ win: {} }, async () => {
    await useFontStore.getState().load();
    assert.equal(useFontStore.getState().status, "unavailable");
    assert.match(useFontStore.getState().reason ?? "", /Chromium-based browsers/);
  });
});
