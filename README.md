# Auto Apply Bot — Aswanth Sonaimuthu

An intelligent job application agent that controls a real Chrome browser to automatically find and apply to jobs on LinkedIn, Naukri, Internshala, and more.

---

## How It Works

1. You open Chrome with remote debugging enabled
2. You log into your job sites normally (LinkedIn, Naukri, etc.)
3. You run the bot
4. The bot navigates each site, scores every job (1–10), and auto-fills and submits applications for matching jobs
5. A local dashboard at `http://localhost:3000` shows your application history

---

## Quick Start

### Step 1 — Install Node.js (if not already installed)

Download from https://nodejs.org (version 18 or newer), then verify:
```bash
node --version
```

### Step 2 — Install dependencies

```bash
cd auto-apply-bot
npm install
```

### Step 3 — Install Playwright MCP

```bash
npm install -g @playwright/mcp@latest
```

### Step 4 — Set your Gemini API Key

1. Go to https://aistudio.google.com/apikey
2. Create a free API key
3. Open the `.env` file and set:

```
GEMINI_API_KEY=your-actual-key-here
```

### Step 5 — Open Chrome with remote debugging

```bash
# Linux:
google-chrome --remote-debugging-port=9222

# Mac:
/Applications/Google\ Chrome.app/Contents/MacOS/Google\ Chrome --remote-debugging-port=9222

# Windows:
"C:\Program Files\Google\Chrome\Application\chrome.exe" --remote-debugging-port=9222
```

### Step 6 — Log in to your job sites

In the Chrome window that opened, manually log in to:
- https://www.linkedin.com
- https://www.naukri.com
- https://internshala.com

The bot will use your existing logged-in sessions.

### Step 7 — Start the Playwright MCP server

Open a NEW terminal and run:

```bash
npx @playwright/mcp --port 9222
```

### Step 8 — Run in dry-run mode first (safe test)

The `.env` file has `DRY_RUN=true` by default. This means the bot does everything EXCEPT actually click Submit.

```bash
npm start
```

Watch the console output. Open http://localhost:3000 to see the dashboard.

### Step 9 — Go live

Once you're happy with the dry-run results, open `.env` and change:

```
DRY_RUN=false
```

Then run again:

```bash
npm start
```

---

## Configuration Files

### `.env` — Main settings

| Variable | Default | Description |
|---|---|---|
| `GEMINI_API_KEY` | *(required)* | Your Gemini API key |
| `DRY_RUN` | `true` | Set to `false` to actually submit |
| `DAILY_LIMIT` | `10` | Max applications per day |
| `MAX_PER_RUN` | `5` | Max submissions per single run |
| `MIN_SCORE` | `6` | Minimum job match score (1-10) to apply |
| `DASHBOARD_PORT` | `3000` | Local dashboard port |

### `config/perfil.json` — Your profile (pre-filled from your resume)

Already configured with your data:
- Name, email, phone, LinkedIn, GitHub, portfolio
- Skills: Java, Spring Boot, Spring Security, REST APIs, Hibernate, MySQL, PostgreSQL...
- Keywords targeting Java/Backend/Full Stack Developer roles in India

### `config/respostas.json` — Pre-written answers to common form questions

Customize how the bot answers:
- "What is your salary expectation?"
- "When can you start?"
- "What are your strengths?"
- "Why do you want to work here?"

### `config/sites.json` — Which job sites to search

Currently active:
- LinkedIn (Easy Apply)
- Naukri
- Internshala

To enable more sites, open `config/sites.json` and change `"ativo": false` to `"ativo": true` for Indeed India or Wellfound.

---

## Resume

Your resume is at `assets/Aswanth-Resume.pdf`. The bot attaches it automatically when forms require an upload.

---

## Dashboard

While the bot runs, open http://localhost:3000 in your browser to see:
- Applications submitted today
- Job scores and company names
- Error log and failure reasons
- Historical statistics

---

## Notifications (Optional)

**Email:** Set `SMTP_USER`, `SMTP_PASS` (use a Gmail App Password from myaccount.google.com/apppasswords), and `EMAIL_RECIPIENT` in `.env`.

**Telegram:** Create a bot via @BotFather, get your `chat_id` from the getUpdates API, then set `TELEGRAM_BOT_TOKEN` and `TELEGRAM_CHAT_ID` in `.env`.

---

## Auto-Schedule

To run every morning at 9:00 AM automatically:

```
CRON_ENABLED=true
CRON_TIME=09:00
```

Keep a terminal open running `npm start`.

---

## Troubleshooting

| Problem | Fix |
|---|---|
| "Could not connect to Chrome" | Make sure Chrome is open with `--remote-debugging-port=9222` and Playwright MCP is running |
| "GEMINI_API_KEY not set" | Check `.env` has the key without extra spaces |
| Bot skips all jobs | Lower `MIN_SCORE` in `.env` (try 5), verify you're logged in to the job sites |
| Daily limit reached | Bot stops at `DAILY_LIMIT`. Run again tomorrow or increase the limit |

---

## File Structure

```
auto-apply-bot/
├── .env                    ← Your settings (fill GEMINI_API_KEY here)
├── assets/
│   └── Aswanth-Resume.pdf  ← Your resume
├── config/
│   ├── perfil.json         ← Your profile (pre-filled)
│   ├── respostas.json      ← Common form answers
│   ├── curriculos.json     ← Resume selection rules
│   └── sites.json          ← Job sites to search
├── src/                    ← Bot source code
├── logs/                   ← Execution logs (auto-created)
└── data/                   ← Database and screenshots (auto-created)
```

---

Credits: Based on [auto-apply-bot](https://github.com/LuisMIguelFurlanettoSousa/auto-apply-bot). Translated to English and configured for Aswanth Sonaimuthu's Java Full Stack Developer job search.
