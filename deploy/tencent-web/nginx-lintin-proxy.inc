# Slow or oversized clients are cut off; uploads raise the body limit below.
client_header_timeout 15s;
client_body_timeout 60s;
send_timeout 60s;
keepalive_timeout 65s;
client_max_body_size 10m;
limit_conn lintin_conn 40;

# C-layer streaming gzip for JSON and static text assets (never SSE or audio/video).
gzip on;
gzip_vary on;
gzip_proxied any;
gzip_comp_level 5;
gzip_min_length 1024;
gzip_types
    application/json
    application/javascript
    text/css
    text/plain
    text/x-component
    text/xml
    application/xml
    application/xml+rss
    image/svg+xml;

add_header X-Content-Type-Options "nosniff" always;
add_header X-Frame-Options "DENY" always;
add_header Referrer-Policy "same-origin" always;
add_header Permissions-Policy "camera=(), microphone=(), geolocation=()" always;

proxy_http_version 1.1;
proxy_set_header Host $host;
proxy_set_header X-Forwarded-Host $host;
# Overwrite, never append: the login rate limit keys on the first forwarded address.
proxy_set_header X-Forwarded-For $remote_addr;
proxy_set_header X-Forwarded-Proto https;
proxy_set_header Connection "";
# Strip Accept-Encoding once at server scope so loopback upstreams (:8877 & :3000) never
# double-compress, and NEVER place proxy_set_header inside a location block (which would
# drop outer X-Forwarded-For, Connection "", and Host inheritance in nginx).
proxy_set_header Accept-Encoding "";
# Ask answers stream (the API sends X-Accel-Buffering: no); uploads stream through.
proxy_request_buffering off;
proxy_read_timeout 600s;
proxy_send_timeout 600s;

# Hidden files, source maps and source or config files are never served.
location ~ /\. {
    return 404;
}
location ~* \.(?:map|env|git|ts|tsx|py|toml|lock|sql|sqlite3?|bak|log|ya?ml)$ {
    return 404;
}

location = /api/auth/request-code {
    limit_req zone=lintin_login burst=5 nodelay;
    proxy_pass http://lintin_api_backend;
}
location = /api/auth/verify {
    limit_req zone=lintin_login burst=10 nodelay;
    proxy_pass http://lintin_api_backend;
}
# Password work is memory-hard, and reset/delete codes send mail.
location ~ ^/api/(auth/password/(login|signup|request-reset|reset)|account/delete-code)$ {
    client_max_body_size 16k;
    limit_req zone=lintin_login burst=5 nodelay;
    proxy_pass http://lintin_api_backend;
}
# SSE answer stream: never buffer or gzip-delay event chunks.
location = /api/ask/stream {
    limit_req zone=lintin_api burst=20 nodelay;
    gzip off;
    proxy_buffering off;
    proxy_pass http://lintin_api_backend;
}
# Audio and byte-range streams: pass Range/206/307 straight through unbuffered.
location ~ ^/api/(?:episodes/\d+|clips/[^/]+)/audio$ {
    limit_req zone=lintin_api burst=60 nodelay;
    gzip off;
    proxy_buffering off;
    proxy_pass http://lintin_api_backend;
}
# Uploads are capped at 500 MB by the API.
location = /api/uploads {
    client_max_body_size 520m;
    limit_req zone=lintin_api burst=20 nodelay;
    gzip off;
    proxy_buffering off;
    proxy_pass http://lintin_api_backend;
}
location /api/ {
    limit_req zone=lintin_api burst=60 nodelay;
    proxy_pass http://lintin_api_backend;
}
# Immutable static Next bundles should not drain the 20r/s API token bucket on cold loads.
location ^~ /_next/static/ {
    proxy_pass http://lintin_web_backend;
}
location / {
    limit_req zone=lintin_api burst=120 nodelay;
    # Next's route skeleton and RSC chunks must reach the browser as they render.
    # https://nextjs.org/docs/app/guides/self-hosting#streaming-and-suspense
    proxy_buffering off;
    proxy_pass http://lintin_web_backend;
}
