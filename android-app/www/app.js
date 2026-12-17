import { CapacitorHttp } from "./vendor/capacitor-core.js";
import { getRequiredEnvironmentVariables } from "./core/auth.js";
import { validateConfig } from "./core/config.js";
import { runBenchmark } from "./core/runner.js";
import { createNativeFetch } from "./native-fetch.js";

const configFile = document.querySelector("#config-file");
const configSummary = document.querySelector("#config-summary");
const credentialsCard = document.querySelector("#credentials-card");
const credentialFields = document.querySelector("#credential-fields");
const runButton = document.querySelector("#run");
const runStatus = document.querySelector("#run-status");
const results = document.querySelector("#results");
const exportButton = document.querySelector("#export");
let config = null;
let latestResult = null;
const nativeFetch = createNativeFetch(CapacitorHttp);

function showConfig(input, { example = false } = {}) {
  const validated = validateConfig(input);
  const requiredNames = getRequiredEnvironmentVariables(validated);
  config = validated;
  latestResult = null;
  exportButton.disabled = true;
  results.textContent = "No benchmark run yet.";
  credentialFields.replaceChildren();

  for (const name of requiredNames) {
    const label = document.createElement("label");
    label.className = "field";
    label.textContent = name;
    const inputElement = document.createElement("input");
    inputElement.name = name;
    inputElement.type = "password";
    inputElement.autocomplete = "off";
    inputElement.autocapitalize = "off";
    inputElement.spellcheck = false;
    inputElement.required = true;
    label.append(inputElement);
    credentialFields.append(label);
  }

  credentialsCard.hidden = requiredNames.length === 0;
  configSummary.textContent =
    `${validated.endpoints.length} endpoint(s), ${validated.experiments.length} profile(s), `
    + `up to ${validated.plannedRequests} requests.`;
  runStatus.textContent = example
    ? "Example loaded for reference. Import your own authorized endpoint config before running."
    : "Ready. Credentials are requested only for this run.";
  runButton.disabled = example;
}

async function loadConfigFile(file) {
  try {
    showConfig(JSON.parse(await file.text()));
  } catch (error) {
    config = null;
    latestResult = null;
    credentialFields.replaceChildren();
    runButton.disabled = true;
    exportButton.disabled = true;
    credentialsCard.hidden = true;
    configSummary.textContent = "Config was not accepted.";
    runStatus.textContent = error.message;
  }
}

configFile.addEventListener("change", async () => {
  const [file] = configFile.files ?? [];
  if (file) await loadConfigFile(file);
});

document.querySelector("#load-example").addEventListener("click", async () => {
  try {
    const response = await fetch("./config.example.json");
    if (!response.ok) throw new Error("Could not load the bundled example.");
    showConfig(await response.json(), { example: true });
  } catch (error) {
    runStatus.textContent = error.message;
  }
});

runButton.addEventListener("click", async () => {
  if (!config) return;
  const env = Object.fromEntries(
    [...credentialFields.querySelectorAll("input")].map((input) => [input.name, input.value]),
  );
  runButton.disabled = true;
  exportButton.disabled = true;
  runStatus.textContent = "Running. The benchmark stops on protection or overload signals.";
  results.textContent = "";
  try {
    latestResult = await runBenchmark(config, { env, fetchImpl: nativeFetch });
    results.textContent = JSON.stringify(latestResult, null, 2);
    runStatus.textContent = latestResult.stopped
      ? `Stopped: ${latestResult.stopReason?.reason ?? "safety limit"}. Review before running again.`
      : "Benchmark finished.";
    exportButton.disabled = false;
  } catch (error) {
    latestResult = null;
    results.textContent = "No result was saved.";
    runStatus.textContent = error.message;
  } finally {
    for (const input of credentialFields.querySelectorAll("input")) {
      input.value = "";
    }
    for (const name of Object.keys(env)) env[name] = "";
    runButton.disabled = false;
  }
});

exportButton.addEventListener("click", () => {
  if (!latestResult) return;
  const content = `${JSON.stringify(latestResult, null, 2)}\n`;
  if (!navigator.clipboard?.writeText) {
    runStatus.textContent = "Copy is unavailable; select and copy the results above.";
    return;
  }
  navigator.clipboard.writeText(content).then(
    () => { runStatus.textContent = "Results copied to the clipboard."; },
    () => { runStatus.textContent = "Copy is unavailable; select and copy the results above."; },
  );
});
