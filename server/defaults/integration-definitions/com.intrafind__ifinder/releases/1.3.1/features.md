# iFinder 1.3.1

- The search page loads iFinder's translations from iFinder. Before, the web UI asked iHub's own address for them (`/i18n/en/messages.json`), and the page did not load.
- **iFinder web UI configuration** (`searchUiConfigUrl`) sets the config.json the page starts the web UI with. Empty loads `/configs/config.json` from the web UI address, as before.
- **iFinder web UI settings** (`searchUiConfigOverrides`) override single settings of that config.json, one `key=value` per line, for example `defaultI18nPath=https://ifinder.example.com/i18n/`. A value in JSON (`true`, `30000`, `"text"`) keeps its type. These settings win over the addresses iHub sets itself.
- Installations move to 1.3.1 without a migration and no action shows as changed.
