// Runs in GitHub Actions before deploy: makes sure the KV storage and the workers.dev subdomain exist.
// Needs CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID. Writes the KV id into wrangler.toml (only inside the CI run).
import fs from "node:fs";

const token = process.env.CLOUDFLARE_API_TOKEN, account = process.env.CLOUDFLARE_ACCOUNT_ID;
if (!token || !account) { console.error("::error::Add CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID in GitHub → Settings → Secrets and variables → Actions"); process.exit(1); }
const api = async (path, init = {}) => {
  const r = await fetch(`https://api.cloudflare.com/client/v4/accounts/${account}${path}`, { ...init, headers: { authorization: `Bearer ${token}`, "content-type": "application/json" } });
  const j = await r.json().catch(() => ({}));
  return { status: r.status, ...j };
};

// 1. KV namespace for user settings
const TITLE = "kalit-bot-users";
let list = await api("/storage/kv/namespaces?per_page=100");
if (!list.success) { console.error("::error::Cloudflare API refused the token. Create it from the template “Edit Cloudflare Workers”.", JSON.stringify(list.errors)); process.exit(1); }
let ns = list.result.find(n => n.title === TITLE);
if (!ns) { const c = await api("/storage/kv/namespaces", { method: "POST", body: JSON.stringify({ title: TITLE }) }); if (!c.success) { console.error("::error::Could not create KV:", JSON.stringify(c.errors)); process.exit(1); } ns = c.result; console.log("Created KV namespace", ns.id); }
else console.log("KV namespace exists", ns.id);
const toml = "bot/wrangler.toml";
fs.writeFileSync(toml, fs.readFileSync(toml, "utf8").replace("KV_NAMESPACE_ID", ns.id));

// 2. workers.dev subdomain (new accounts may not have one yet)
let sub = await api("/workers/subdomain");
let name = sub.success && sub.result && sub.result.subdomain;
if (!name) {
  const want = "kalit-" + Math.random().toString(36).slice(2, 8);
  const c = await api("/workers/subdomain", { method: "PUT", body: JSON.stringify({ subdomain: want }) });
  if (!c.success) { console.error("::error::Open dash.cloudflare.com → Workers & Pages once to create your workers.dev subdomain, then re-run.", JSON.stringify(c.errors)); process.exit(1); }
  name = c.result.subdomain; console.log("Created workers.dev subdomain", name);
}
console.log("workers.dev subdomain:", name);
fs.appendFileSync(process.env.GITHUB_OUTPUT || "/dev/null", `subdomain=${name}\n`);
