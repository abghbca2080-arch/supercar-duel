// Server address for the online game. The build step (npm run build) overwrites this file from the SERVER_URL
// environment variable, e.g. SERVER_URL=wss://your-race-server.onrender.com
// Leave empty if the game server itself serves this website (same origin) - the page then connects to its own host.
window.RACE_CONFIG = { serverUrl: "" };
