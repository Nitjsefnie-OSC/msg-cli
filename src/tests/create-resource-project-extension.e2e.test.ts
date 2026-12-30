import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { execFileSync } from "child_process";
import { mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "fs";
import { dirname, join } from "path";
import { tmpdir } from "os";
import { fileURLToPath } from "url";
import CreateResource from "../commands/create/resource.js";
import { setupInitializedApp } from "./e2e-helpers.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const CLI_ROOT = join(__dirname, "..", "..");

/**
 * Prints which project the resource uses, and the sample formatted with
 * { name: "Ada" }. bidiIsolation leaves out the invisible characters around
 * the parameter.
 */
const READ_RESOURCE = `
import * as messages from './i18n/resources/Messages.msg.js';
const { resource } = messages;
console.log(JSON.stringify({
  version: resource.getProject().project?.version,
  lang: resource.attributes.lang,
  sample: resource.get('sampleKey2').format({ name: 'Ada' }, { bidiIsolation: 'none' }),
}));
`;

type ProjectStyle = "export default" | "module.exports";

/** Source of a project file; `version` tells the .ts project from the .js one. */
function projectSource(
  style: ProjectStyle,
  options: { version: number; format: string; sourceLocale: string; typed: boolean }
): string {
  const { version, format, sourceLocale, typed } = options;
  const data = `MsgProject.create({
  project: { name: 'Main', format: '${format}', version: ${version} },
  locales: { sourceLocale: '${sourceLocale}', pseudoLocale: 'en-XA', targetLocales: {} },
  loader: async ()${typed ? ": Promise<any>" : ""} => ({ title: '', attributes: {}, notes: [], messages: [] }),
})`;
  return style === "export default"
    ? `import { MsgProject } from '@worldware/msg';\nexport default ${data};\n`
    : `const { MsgProject } = require('@worldware/msg');\nmodule.exports = ${data};\n`;
}

/**
 * #94: the generated file must import the project file the command read,
 * whatever its extension. These tests run the generated file in plain Node, as
 * an app would.
 */
describe.each<{ label: string; isEsm: boolean; style: ProjectStyle }>([
  { label: "ESM", isEsm: true, style: "export default" },
  { label: "CJS", isEsm: false, style: "module.exports" },
  { label: "CJS", isEsm: false, style: "export default" },
])("project file extension ($label, $style)", ({ isEsm, style }) => {
  const TS_PROJECT = { version: 1, format: "MF2", sourceLocale: "en-GB", typed: true };
  const JS_PROJECT = { version: 2, format: "MF1", sourceLocale: "en-US", typed: false };
  let tmp: string;
  let origCwd: string;

  beforeEach(() => {
    // Resolve symlinks (macOS /var -> /private/var) to match process.cwd().
    tmp = realpathSync(mkdtempSync(join(tmpdir(), "msg-project-ext-e2e-")));
    origCwd = process.cwd();
    process.chdir(tmp);
    symlinkSync(join(CLI_ROOT, "node_modules"), join(tmp, "node_modules"), "dir");
    vi.spyOn(CreateResource.prototype, "log").mockImplementation(() => {});
    setupInitializedApp(tmp, isEsm);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    process.chdir(origCwd);
    rmSync(tmp, { recursive: true, force: true });
  });

  function writeProject(extension: ".ts" | ".js"): void {
    writeFileSync(
      join(tmp, "i18n", "projects", `Main${extension}`),
      extension === ".ts"
        ? projectSource(style, TS_PROJECT)
        : // A .js project is written the way `create project` writes it.
          projectSource(isEsm ? "export default" : "module.exports", JS_PROJECT)
    );
  }

  function readResource(): unknown {
    writeFileSync(join(tmp, "read-resource.mjs"), READ_RESOURCE);
    // stdio "pipe": if Node fails, the thrown error includes its stderr.
    const output = execFileSync(process.execPath, ["read-resource.mjs"], {
      cwd: tmp,
      encoding: "utf-8",
      stdio: "pipe",
    });
    return JSON.parse(output);
  }

  test.each([
    { files: [".ts"] as const, used: TS_PROJECT },
    { files: [".js"] as const, used: JS_PROJECT },
    { files: [".ts", ".js"] as const, used: TS_PROJECT },
  ])("$files: the resource uses the project the command read", async ({ files, used }) => {
    files.forEach(writeProject);
    await CreateResource.run(["Main", "Messages"], CLI_ROOT);

    expect(readResource()).toEqual({
      version: used.version,
      lang: used.sourceLocale,
      sample: "Hi, Ada",
    });
  });
});
