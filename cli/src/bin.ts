import { parseArgs } from "node:util";

import { apply } from "./commands/apply.js";
import { devSeed } from "./commands/dev-seed.js";
import { doctor } from "./commands/doctor.js";
import { init } from "./commands/init.js";
import { login, logout, whoami } from "./commands/login.js";
import { CliError, createOutput, printError } from "./output.js";
// Inlined by the bundler, so `--version` always matches the published package.
import { version as VERSION } from "../package.json";

const HELP = `userbox — set up Userbox in your app

Usage: userbox <command> [options]

Commands
  login              Log in as a tenant admin (interactive, human only)
  logout             Forget the local login
  whoami             Show the current login
  init               Set up this app: env, API key, SDKs, auth files
  apply              Sync userbox.yaml (permissions and roles) to the environment
  dev seed           Create a dev workspace with an admin and a member user
  doctor             Check this app's Userbox setup (--go-live: before launch)

Options
  --json             Machine-readable output (for coding agents)
  --yes, -y          Apply without asking (apply)
  --force            init: replace existing USERBOX_* values in .env.local
  --origin <url>     init: the app origin (default http://localhost:3000)
  --skip-install     init: do not install the SDKs
  --env <name>       init, apply, dev seed: target this environment (slug,
                     name or type, e.g. development) instead of the default
                     one, which is production for a new tenant. init adds
                     the redirect domain to that environment too and writes
                     its slug to NEXT_PUBLIC_USERBOX_ENVIRONMENT, so hosted
                     sign-in checks that environment's redirect domains
  --workspaces-write init: let the API key create workspaces (scope
                     workspaces:write), for a backend that creates a
                     workspace per customer with createWorkspace()
  --backend-only     init, doctor: this project is only the API (e.g. a
                     Fastify server): API key and @userbox/node, no React
                     SDK, no auth files, no redirect domain. A project with
                     no frontend framework is treated this way already
  --frontend-only    init, doctor: this Next.js app calls no Userbox API from
                     its own server (a separate backend does): React SDK,
                     auth files and redirect domain, no API key
  --go-live          doctor: also check the production environment for
                     localhost redirect domains and the dev workspace
  --api-url <url>    login: the Userbox API (default https://api.test.userbox.app)
  --invite <email[:role]>  dev seed: invite a user (repeatable, role defaults to member)
  --help, -h         Show this help
  --version, -v      Show the version

Docs: https://docs.test.userbox.app/llms.txt`;

export interface Flags {
  json: boolean;
  yes: boolean;
  force: boolean;
  origin?: string;
  skipInstall: boolean;
  apiUrl?: string;
  invite: string[];
  /** `--env`: an environment slug, name or type; the default environment when absent. */
  env?: string;
  goLive: boolean;
  /** `--workspaces-write`: init adds the `workspaces:write` scope to the API key. */
  workspacesWrite: boolean;
  /** `--backend-only`: init/doctor treat the project as the API side only. */
  backendOnly?: boolean;
  /** `--frontend-only`: init/doctor treat the project as the Next.js side only. */
  frontendOnly?: boolean;
}

async function main(argv: string[]): Promise<number> {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    strict: true,
    options: {
      json: { type: "boolean", default: false },
      yes: { type: "boolean", short: "y", default: false },
      force: { type: "boolean", default: false },
      origin: { type: "string" },
      "skip-install": { type: "boolean", default: false },
      "api-url": { type: "string" },
      invite: { type: "string", multiple: true, default: [] },
      env: { type: "string" },
      "go-live": { type: "boolean", default: false },
      "workspaces-write": { type: "boolean", default: false },
      "backend-only": { type: "boolean", default: false },
      "frontend-only": { type: "boolean", default: false },
      help: { type: "boolean", short: "h", default: false },
      version: { type: "boolean", short: "v", default: false },
    },
  });
  const flags: Flags = {
    json: values.json,
    yes: values.yes,
    force: values.force,
    origin: values.origin,
    skipInstall: values["skip-install"],
    apiUrl: values["api-url"],
    invite: values.invite,
    env: values.env,
    goLive: values["go-live"],
    workspacesWrite: values["workspaces-write"],
    backendOnly: values["backend-only"],
    frontendOnly: values["frontend-only"],
  };
  if (values.version) {
    process.stdout.write(`${VERSION}\n`);
    return 0;
  }
  const command = positionals.join(" ");
  if (values.help || command === "") {
    process.stdout.write(`${HELP}\n`);
    return 0;
  }
  const out = createOutput(flags.json);
  try {
    switch (command) {
      case "login":
        await login(flags, out);
        break;
      case "logout":
        logout(out);
        break;
      case "whoami":
        await whoami(out);
        break;
      case "init":
        await init(flags, out);
        break;
      case "apply":
        await apply(flags, out);
        break;
      case "dev seed":
        await devSeed(flags, out);
        break;
      case "doctor":
        return await doctor(flags, out);
      default:
        throw new CliError("UNKNOWN_COMMAND", `unknown command "${command}"`, "Run `userbox --help`.");
    }
    return 0;
  } catch (err) {
    printError(err, flags.json);
    return 1;
  }
}

main(process.argv.slice(2)).then(
  (code) => process.exit(code),
  (err) => {
    printError(err, process.argv.includes("--json"));
    process.exit(1);
  },
);
