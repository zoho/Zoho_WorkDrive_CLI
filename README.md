# Zoho WorkDrive CLI

![Beta](https://img.shields.io/badge/status-beta-green?labelColor=red) ![Node.js](https://img.shields.io/badge/Node.js-24%2B-yellow?labelColor=blue&logo=node.js&logoColor=white)

**Manage and automate Zoho WorkDrive directly from your terminal.**

Zoho WorkDrive CLI is a command-line interface that makes it easy to interact with Zoho WorkDrive using ready-to-use commands. It provides access to WorkDrive APIs through a simple terminal interface, allowing you to manage files, folders, sharing, templates, workflows, and more without manually constructing API requests.

Whether you're performing routine file operations, automating repetitive tasks, or integrating WorkDrive into scripts and development workflows, WorkDrive CLI helps you get things done efficiently from your terminal.

---

## Why WorkDrive CLI?

- 🔐 **Secure authentication** – Authenticate using Zoho OAuth 2.0 with PKCE.
- 👤 **Multiple accounts** – Manage multiple Zoho accounts independently using named profiles.
- 🔑 **Secure credential storage** – Store credentials in the operating system's credential manager using Keytar, with an AES-256-GCM encrypted-file fallback.
- 📁 **Easy WorkDrive management** – Manage files, folders, sharing, templates, workflows, and other WorkDrive resources.
- 💻 **Cross-platform support** – Run on macOS, Windows, and Linux.
- ⚙️ **Automation-friendly** – Integrate WorkDrive operations into shell scripts and development workflows.
- 🤖 **Works with AI assistants** – Let an LLM or AI agent invoke WorkDrive CLI commands in your terminal.

---

## Table of Contents

- [Getting Started](#getting-started)
  - [Prerequisites](#prerequisites)
  - [Installation](#installation)
  - [Authentication](#authentication)
- [Profile Management](#profile-management)
- [Secure Credential Storage](#secure-credential-storage)
- [Usage](#usage)
  - [Global Options](#global-options)
  - [Authentication Commands](#authentication-commands)
  - [Maintenance Commands](#maintenance-commands)
  - [Generated Command Groups](#generated-command-groups)
  - [Getting Command Help](#getting-command-help)
  - [Output Modes](#output-modes)
- [API Specification Management](#api-specification-management)
- [Uninstallation](#uninstallation)
- [Development](#development)
  - [Clone the Repository](#clone-the-repository)
  - [Install Dependencies](#install-dependencies)
  - [Prepare and Package](#prepare-and-package)
  - [Run Tests](#run-tests)

---

## Getting Started

### Prerequisites

Before installing WorkDrive CLI, ensure that you have:

- Node.js 24.0.0 or later
- npm (included with Node.js)

### Installation

Install Zoho WorkDrive CLI globally using npm.

**macOS and Linux**

```bash
sudo npm install -g @zoho-corp/workdrive-cli@beta
```

**Windows**

```bash
npm install -g @zoho-corp/workdrive-cli@beta
```

Verify that the installation was successful:

```bash
workdrive --version
```

### Authentication

Before using WorkDrive commands, authenticate with your Zoho account.

```bash
workdrive login
```

WorkDrive CLI uses the Zoho OAuth 2.0 Authorization Code flow with PKCE.

The authentication process:

1. Opens your default browser and redirects you to the Zoho sign-in page.
2. Allows you to authorize WorkDrive CLI using your Zoho account.
3. Completes authentication through a temporary localhost callback server.
4. Stores the resulting credentials using the configured secure storage mechanism.

Once authentication is complete, you can start executing WorkDrive commands.

---

## Profile Management

WorkDrive CLI supports named profiles, allowing you to manage multiple Zoho accounts independently.

Each profile maintains its own authentication session and configuration. Use the `--profile` option to select a profile when executing commands.

If no profile is specified, the CLI uses the `default` profile.

### Examples

**Authenticate using the default profile**

```bash
workdrive login
```

**Authenticate using a named profile**

```bash
workdrive login --profile personal
```

**Execute a command using a named profile**

```bash
workdrive files:get --profile personal
```

**Log out from the default profile**

```bash
workdrive logout
```

**Log out from a named profile**

```bash
workdrive logout --profile personal
```

Profiles allow you to switch between different Zoho accounts without repeatedly changing authentication configurations.

---

## Secure Credential Storage

WorkDrive CLI prioritizes secure credential storage.

When available, Keytar is used to store credentials in the operating system's native credential manager. If Keytar is unavailable, WorkDrive CLI falls back to an AES-256-GCM encrypted file.

### Platform Support

| Platform | Secure Storage | Requirement |
|---|---|---|
| macOS | Keychain | Built-in |
| Windows | Credential Manager | Built-in |
| Linux | Secret Service (libsecret) | May require installation |

### Linux Configuration

On Linux systems, install `libsecret-1-dev` to enable native secure credential storage.

For Debian and Ubuntu:

```bash
sudo apt install libsecret-1-dev
```

### Encrypted File Fallback

If Keytar is unavailable, WorkDrive CLI uses an AES-256-GCM encrypted file to store credentials in its configuration directory:

```text
~/.config/workdrive-cli/
```

In this fallback mode, only the access token is stored. Since access tokens expire periodically, you may need to authenticate again when the token expires.

---

## Usage

WorkDrive CLI provides authentication commands, maintenance commands, and generated API commands organized into resource-based command groups.

### Using WorkDrive CLI with LLMs

WorkDrive CLI can be used in LLM-powered workflows. When an LLM or AI agent has access to a terminal or command-execution tool, it can invoke WorkDrive CLI commands on your behalf based on your instructions.

For example, you can ask an AI agent to perform a WorkDrive operation in natural language. The agent can identify the appropriate CLI command, execute it, and use the command output to continue the task.

To enable this workflow:

1. Install WorkDrive CLI in the environment where the LLM or AI agent can execute commands.
2. Authenticate with your Zoho account using `workdrive login`.
3. Give the agent access to the CLI through its terminal or command-execution capability.
4. Ask the agent to perform WorkDrive operations using the available CLI commands.

### Global Options

The following options are available across CLI commands where applicable.

| Option | Description |
|---|---|
| `-V, --version` | Display the CLI version. |
| `--profile <name>` | Select the profile to use. |
| `--compact` | Output compact, machine-readable JSON. |
| `--json` | Deprecated alias for `--compact`. |
| `--raw` | Output the exact raw WorkDrive API payload where available. Takes precedence over `--compact`. |
| `--verbose` | Enable verbose logging. |
| `--dry-run` | Display intended write operations without executing them. |
| `--color` | Enable colored terminal output (default: enabled). |
| `--no-color` | Disable colored terminal output. |
| `-h, --help` | Display help information. |

### Authentication Commands

Manage your Zoho authentication sessions.

| Command | Description |
|---|---|
| `workdrive login` | Authenticate a profile using Zoho OAuth with the PKCE loopback flow. |
| `workdrive logout` | Remove the saved OAuth session for the selected profile. |
| `workdrive uninstall` | Remove all saved profiles and OAuth tokens, and uninstall the global npm package. |

### Maintenance Commands

| Command | Description |
|---|---|
| `workdrive specs:update` | Download the latest OpenAPI specifications ZIP from the CDN and generate CLI commands based on the latest specifications. |

### Generated Command Groups

WorkDrive CLI generates API commands from WorkDrive OpenAPI specifications.

Commands are organized into resource-based groups. Each group provides access to the corresponding WorkDrive API operations.

| Command Group | Description |
|---|---|
| `changes` | Change tracking operations. |
| `chunk-upload` | Chunked file upload operations. |
| `collections` | Collection management. |
| `comments` | Comment management. |
| `data-templates` | Data template operations. |
| `files` | File management. |
| `folder-customization` | Folder customization operations. |
| `follow-updates` | Follow-update operations. |
| `groupmembers` | Group member management. |
| `groups` | Group management. |
| `labels` | Label management. |
| `links` | Link management. |
| `member-files` | Member file operations. |
| `private-space` | Private space operations. |
| `search` | WorkDrive search operations. |
| `sharing` | Sharing and permission management. |
| `specs` | Specification-related operations. |
| `team-members` | Team member management. |
| `teamfoldermembers` | Team folder member management. |
| `teamfolders` | Team folder management. |
| `teams` | Team management. |
| `templates` | Template management. |
| `users` | User-related operations. |
| `versions` | File version management. |
| `workflows` | Workflow management. |

### Getting Command Help

WorkDrive CLI provides built-in help for commands and command groups.

Use `--help` to view available subcommands, arguments, and options.

Examples:

```bash
# General CLI help
workdrive --help

# Authentication command help
workdrive login --help

# Command group help
workdrive sharing --help

# Specific generated command help
workdrive sharing:update-role --help
workdrive files:get --help
```

### Output Modes

API commands support different output modes depending on the requirements of your workflow.

| Mode | Behavior |
|---|---|
| Default | Compact JSON output. |
| `--compact` | Explicit compact, machine-readable JSON output. |
| `--raw` | Exact raw WorkDrive API payload where available. |

**Note:**
- `--raw` takes precedence over `--compact`.
- `--json` is deprecated and is retained as an alias for `--compact`.

---

## API Specification Management

WorkDrive CLI uses OpenAPI specifications to generate its API commands.

The specifications are maintained separately and downloaded from the CDN when required.

To download the latest specifications and generate CLI commands based on them, execute:

```bash
workdrive specs:update
```

Keeping the specifications updated allows you to generate commands based on the latest available API definitions.

---

## Uninstallation

To uninstall WorkDrive CLI and remove its locally saved authentication data, execute:

```bash
workdrive uninstall
```

**Warning:** This command deletes all saved profiles and OAuth tokens associated with WorkDrive CLI and removes the globally installed npm package.

---

## Development

Follow these instructions to set up the project locally
### Clone the Repository

```bash
git clone <repository-url>
cd workdrive-cli
```

### Install Dependencies

Ensure that Node.js 24.0.0 or later and npm are installed.

Install the dependencies using:

```bash
npm install
```

### Prepare and Package

Run the package preparation script:

```bash
npm run prepack
```

Create an npm package tarball:

```bash
npm pack
```

### Run Tests

Run the test suite:

```bash
npm test
```

Run TypeScript type checking:

```bash
npm run typecheck
```

Run ESLint:

```bash
npm run lint
```