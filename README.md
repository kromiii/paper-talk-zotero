# Paper Talk for Zotero

[![Zotero 7 Support](https://img.shields.io/badge/Zotero-7-green?style=flat-square&logo=zotero&logoColor=CC2936)](https://www.zotero.org)
[![Using Zotero Plugin Template](https://img.shields.io/badge/Using-Zotero%20Plugin%20Template-blue?style=flat-square&logo=github)](https://github.com/windingwind/zotero-plugin-template)
[![License: AGPL-3.0-or-later](https://img.shields.io/badge/License-AGPL--3.0--or--later-blue.svg?style=flat-square)](https://www.gnu.org/licenses/agpl-3.0.html)

**Paper Talk for Zotero** is a Zotero 7 plugin that enables you to have real-time voice conversations about the academic paper you are currently reading, powered by the **Gemini Live API (WebSockets)**.

With this plugin, you can talk to an AI research assistant naturally via your microphone and receive speech output, making literature review interactive, efficient, and hands-free.

---

## 📸 Demo

https://github.com/user-attachments/assets/fea558ac-0267-46d4-807a-fefd3170d744

_(Above: The Paper Talk sidebar section within Zotero's PDF Reader)_

---

## 🚀 Quick Start

### 1. Requirements

- **Zotero 7** (Beta or stable)
- **Node.js** & **npm** (for development build)
- A **Gemini API Key** (from [Google AI Studio](https://aistudio.google.com/))

### 2. Installation

1. Download the latest `.xpi` file from the [Releases](https://github.com/kromiii/paper-talk-zotero/releases) page.
2. Open Zotero, navigate to **Tools** -> **Add-ons**.
3. Drag and drop the `.xpi` file into the Add-ons manager, or click the gear icon and select **Install Add-on From File...**.
4. Restart Zotero if prompted.

### 3. Setup API Credentials

1. Go to **Edit** -> **Preferences** (on Windows/Linux) or **Zotero** -> **Preferences** (on macOS).
2. Click on the **Paper Talk for Zotero** tab.
3. Configure the following settings:
   - **Gemini API Key**: Paste your API key here.
   - **Gemini Model**: Choose your preferred model (e.g. `gemini-3.1-flash-live-preview`).
   - **Live Voice**: Select one of the prebuilt voices (`Zephyr`, `Puck`, `Charon`, `Kore`, `Fenrir`, `Aoede`).
   - **System Prompt**: Customize the instructions for the AI research assistant.
4. Close preferences.

<img width="482" height="273" alt="image" src="https://github.com/user-attachments/assets/779b10f5-5d07-41c1-bfba-13b5b747aad4" />

### 4. How to Use

1. Open any PDF item in Zotero's PDF Reader.
2. In the right-hand panel (Item Pane), click the **Paper Talk** tab icon (microphone icon) to open the sidebar.
3. Click the **Start Chat** button.
4. Allow microphone access when prompted.
5. Once the visualizer transitions to **Listening**, begin speaking!
   - _Example query: "Can you summarize the main contribution of this paper?"_
   - _Example query: "What does the highlighted text mean?" (Highlight some text before speaking)_
   - _Example query: "Explain the formula on this page." (The AI will know which page you are on)_
6. Click **Stop Chat** at any time to end the session.

> [!NOTE]
> **PDF Text Limit:** When starting a chat session, the plugin extracts the full text of the active PDF. To stay within WebSocket payload size guidelines and optimize response latency, the text sent to the Gemini Live API is truncated to the first **50,000 characters** (approximately 8,000 to 10,000 English words). For extremely long journal papers or review articles, the latter parts of the paper (such as appendices and references) may be truncated.

---

## 💡 Recommended Usage

You can customize the **System Prompt** in the preferences to adapt Paper Talk for various scenarios:

- **🗣️ English Conversation Practice**: Set the System Prompt to act as a friendly English conversation partner or professional tutor. Practice your speaking and listening skills while discussing the research topics in the paper.
- **🎓 Presentation & Defense Rehearsal**: Instruct the AI to act as a strict thesis reviewer or conference session chair. Let it ask challenging questions about the methodology, results, or contributions of the paper to prepare you for actual Q&A sessions.
- **📖 Interactive Paper Reading**: Debate the limitations of the paper, brainstorm future research directions, or ask the AI to quiz you on key concepts mentioned in the PDF.

---

## 🛠️ Development

If you want to modify or compile the plugin from source, follow these steps:

### Setup

1. Clone this repository:
   ```bash
   git clone https://github.com/kromiii/paper-talk-zotero.git
   cd paper-talk-zotero
   ```
2. Install dependencies:
   ```bash
   npm install
   ```
3. Copy environment configuration:
   ```bash
   cp .env.example .env
   ```
4. Edit `.env` to set the correct paths to your Zotero binary (especially for development profile launching).

### Available Commands

- **`npm run start`**: Compiles the plugin and launches Zotero with a development profile. Supports hot reloading! Any source file changes will automatically rebuild and reload the extension.
- **`npm run build`**: Compiles the code and packages the extension into an `.xpi` file in `.scaffold/build/`.
- **`npm run lint:check`**: Run Prettier and ESLint check.
- **`npm run lint:fix`**: Automatically fix formatting and ESLint issues.
- **`npm run release`**: Build and package the production extension.

---

## 🤝 Acknowledgements

This plugin was scaffolded and developed using the excellent [zotero-plugin-template](https://github.com/windingwind/zotero-plugin-template) by [@windingwind](https://github.com/windingwind).

## 📄 License

This project is licensed under the **GNU Affero General Public License v3.0 or later (AGPL-3.0-or-later)**. See the [LICENSE](file:///Users/kuromiya/ghq/github.com/kromiii/paper-talk-zotero/LICENSE) file for details.
