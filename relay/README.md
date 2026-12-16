# The "Listen together" relay

Friends in different places need something they can all reach. This is it: a small Node program
with no dependencies, no database and nothing to configure.

The app uses the one at `listen.irc.so` unless told otherwise, so you only need this to run your
own. One person runs it; everyone else only needs an invite link.

```bash
node server.mjs                # port 8790, or PORT=…
```

or with Docker:

```bash
docker build -t modern-music-relay .
docker run -d --restart unless-stopped -p 127.0.0.1:8790:8790 modern-music-relay
```

Put it behind your usual HTTPS proxy. It streams, so turn response buffering off for it. Caddy
needs nothing special; for nginx:

```nginx
location / {
  proxy_pass http://127.0.0.1:8790;
  proxy_http_version 1.1;
  proxy_buffering off;
  proxy_read_timeout 1h;
}
```

Then in the app: **Listen together → Online, on a relay of your own**, and enter its address
(`https://music.example.com`).

Messages are encrypted between the people in the room with a key taken from the invite, which is
never sent to the relay. It can see how many people are in a room and their IP addresses, not what
is playing.
