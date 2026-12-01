## Purpose

Lets the user choose and change which language model generates hints, including their own Claude subscription, and keeps hints flowing when a provider hits a limit, fails or answers slowly.

## ADDED Requirements

### Requirement: Provider profiles
The user SHALL be able to create, edit, test and delete provider profiles. A profile SHALL have a name, a provider type (Anthropic API, OpenAI-compatible API, or Claude subscription), a base URL where applicable, a model id and, for API types, an API key. Presets SHALL be offered for Claude API (Haiku, Sonnet, Opus, labelled "(API)"), Claude subscription, DeepSeek, Groq, Cerebras, OpenRouter, local Ollama and a custom endpoint. The Claude subscription preset SHALL say it is only for Claude Pro/Max owners, needs the `claude` program signed in and takes no key. The model id of a subscription profile SHALL be the model the CLI runs. A saved key SHALL NOT be editable; to change a key the user deletes the profile and adds it again.

#### Scenario: DeepSeek preset
- **WHEN** the user picks the DeepSeek preset and enters a key
- **THEN** the profile is saved with the DeepSeek base URL and an editable model id

#### Scenario: Subscription preset notice
- **WHEN** the user picks the Claude subscription preset
- **THEN** a notice says it is only for Claude Pro/Max owners, needs the `claude` program signed in, and no key field is required

### Requirement: Connection check
Every active profile SHALL be checked automatically when it is activated, when the LLM tab opens, and when its model changes; the "Test" button SHALL re-run the check by hand. The row SHALL show "checking…" while it runs, a green check mark with "checked" on success, or the error text.

#### Scenario: Check passes
- **WHEN** an active profile answers the check
- **THEN** its row shows a green check mark and "checked", and no key reaches the renderer

#### Scenario: Primary check fails
- **WHEN** the primary's check fails or is still running
- **THEN** "Start interview" is disabled and the reason asks to pick another primary model or fix the key

#### Scenario: Backup check fails
- **WHEN** a backup's check fails
- **THEN** start stays allowed, a warning under "Start interview" names the backup, and the backup stays in the chain

### Requirement: Model choice from the provider
When a profile connects (added or "Test"), the app SHALL ask the provider for its model list (`GET <base>/models`; Anthropic `GET /v1/models`) and offer it as choices in the model field; typing a model id by hand SHALL stay possible. The add row SHALL NOT ask for a model: it takes only the preset and the key. Right after "Add" the profile's model SHALL be set to the first id of the returned list (the preset model until the list arrives or when there is none). Later checks SHALL NOT change a chosen model. The Claude subscription profile has no model list and keeps a free text model field.

#### Scenario: List loaded
- **WHEN** a DeepSeek profile with a valid key connects
- **THEN** the model field offers the ids the provider returned (for example `deepseek-flash`, `deepseek-v4-pro`) and the first of them is selected

#### Scenario: Provider gives no list
- **WHEN** the model list request fails or returns nothing
- **THEN** the model field stays a free text field and the connection check result is unaffected

### Requirement: Secret storage
API keys SHALL be stored only in the OS credential store and SHALL NOT appear in settings files, logs or exported diagnostics.

#### Scenario: Settings file has no key
- **WHEN** the user saves a profile with an API key
- **THEN** the settings file on disk contains no key value

### Requirement: Claude subscription option
A separate setting "Use Claude subscription" SHALL route hints through the Claude Code CLI installed on the processing device and logged in with the user's Pro/Max account. The option SHALL be disabled with an explanation when the CLI is missing or not logged in. Requests through this option SHALL NOT be billed to any API key configured in the application.

#### Scenario: CLI not logged in
- **WHEN** the Claude Code CLI is installed but not logged in
- **THEN** the option is disabled and shows how to log in

#### Scenario: No silent API billing
- **WHEN** the subscription option is active and an Anthropic API key exists in the user environment
- **THEN** subscription requests still use the subscription, not that key

#### Scenario: Streaming first token
- **WHEN** a hint is requested through a warm subscription process
- **THEN** text appears as token deltas as the model generates, not as one block after the answer completes

#### Scenario: Warm-up notice
- **WHEN** a session uses the subscription option and its CLI process has not completed a warm-up turn
- **THEN** the warm-up starts by itself when the interview starts, the overlay shows its progress without any mouse action (the band keeps the mouse out), the notice says the session is warm once warm-up finishes, and a failed warm-up is retried with the hint hotkey

### Requirement: Model list and chain
The LLM tab SHALL list every saved profile vertically in an order the user sets with move up/down controls. Each profile SHALL have an "active" checkbox. Exactly one active profile SHALL be marked primary. When the user clears the "active" checkbox of the primary, the first active profile below it in the list SHALL become primary; with none below, the first active profile above it. With no other active profile, no primary is set. The chain of a session SHALL be the primary followed by the other active profiles in list order. Inactive profiles SHALL keep their settings and keys but SHALL NOT be used in a session. "Start interview" SHALL be disabled, with the reason shown, while no primary is set. When the subscription option is the primary, at least one active API profile SHALL follow it in the chain.

#### Scenario: Chain follows list order
- **WHEN** Claude is primary and DeepSeek and Groq are active in that list order
- **THEN** a failover from Claude goes to DeepSeek first, then to Groq

#### Scenario: Inactive profile unused
- **WHEN** a saved profile has its "active" checkbox cleared
- **THEN** it keeps its key and settings and no session request goes to it

#### Scenario: Primary turned off
- **WHEN** Claude is primary, DeepSeek and Groq are active below it in that order, and the user clears Claude's "active" checkbox
- **THEN** DeepSeek becomes primary without user action

#### Scenario: No primary
- **WHEN** no active profile is marked primary
- **THEN** "Start interview" is disabled and shows that a primary model is needed

#### Scenario: Single model
- **WHEN** exactly one profile is active and primary (subscription or API)
- **THEN** the session starts with a one-profile chain

### Requirement: Source indication
Each hint SHALL show which profile produced it, and the overlay SHALL show the current health state of the primary (OK, SLOW, LIMITED, DOWN), so the user knows when paid API usage happens.

#### Scenario: Limit visible
- **WHEN** the subscription is LIMITED
- **THEN** the overlay shows an indicator such as "API (limit)" next to new hints

### Requirement: Sequential failover along the chain
Requests SHALL go to the current profile of the chain one at a time, never in parallel. A trigger SHALL bench the current profile for the rest of the session, cleared only by an application restart: a benched profile SHALL sink to the back of the chain, and the next active profile in list order SHALL become current. A trigger SHALL be any of: an error (connection error, crash or error response), a usage limit, a near-limit warning reported by the subscription, or a first token slower than the slow threshold of 5 seconds.

The turn behavior SHALL be:
- When the current profile returns a first token before the abort threshold of 10 seconds, its answer SHALL be shown for the current turn; if a near-limit warning was seen or the first token was slower than 5 seconds, the profile SHALL be benched and the next turn SHALL start on the next profile.
- When the current profile returns no token within the abort threshold of 10 seconds, or returns an error or a usage limit, the same request SHALL be sent to the next profile immediately and the profile SHALL be benched.
- When every profile of the chain fails on the same turn, the hint SHALL show the error and the notification window SHALL raise an alert.

#### Scenario: Limit mid-interview
- **WHEN** the subscription returns a usage-limit error during a session
- **THEN** the same question is answered by the next profile without user action

#### Scenario: Network error
- **WHEN** the current profile returns a connection error
- **THEN** the next profile receives the request within 100 ms

#### Scenario: Warning benches for the next turn
- **WHEN** the subscription returns its first token at 4 seconds together with a near-limit warning
- **THEN** that answer is shown for the current turn and the next request starts on the next profile

#### Scenario: No answer fails over on the same turn
- **WHEN** the current profile returns no token within 10 seconds
- **THEN** the same request is answered by the next profile and the silent one is benched

#### Scenario: Benched until restart
- **WHEN** a profile has been benched during a session
- **THEN** every profile that is not benched is tried before it until the application restarts

#### Scenario: Chain exhausted
- **WHEN** every profile of the chain fails on the same turn
- **THEN** the hint shows the error and the notification window raises an alert
