# Discord VC Bot

A Discord bot that joins voice channels and stays there forever, with a full economy system, gambling, daily rewards, and a role shop.

## Features
- **10 slash commands**: `/balance`, `/daily`, `/gamble`, `/leaderboard`, `/shop`, `/buyrole`, `/addrole`, `/removerole`, `/give`, `/move`
- **Voice chat leveling**: Earn 10 coins per hour spent in voice channels
- **Daily rewards**: 50 base + streak bonus (up to 140 coins/day)
- **Gambling**: 50/50 coin flip
- **Role shop**: Buy server roles with coins
- **Auto-reconnect**: Rejoins VC if disconnected

## Required Environment Variables
- `DISCORD_BOT_TOKEN` — your bot token
- `DISCORD_GUILD_ID` — server ID
- `DISCORD_VOICE_CHANNEL_ID` — channel ID to join
- `DATABASE_URL` — PostgreSQL connection string
- `PORT` — server port (default 3000)

## Deploy
1. Set env vars on your hosting platform
2. `npm run build` then `npm start`
3. The bot will auto-register slash commands and join the configured VC
