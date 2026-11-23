<?php

return [
    // Proxies allowed to set X-Forwarded-For (the web app's server). Comma separated.
    'trusted_proxies' => array_values(array_filter(array_map(
        'trim',
        explode(',', (string) env('TRUSTED_PROXIES', '127.0.0.1,::1')),
    ))),

    // Real-time tickets are single use and short lived (ADR 0004).
    'realtime_ticket_ttl_seconds' => (int) env('REALTIME_TICKET_TTL_SECONDS', 60),

    // Channel the real-time server LISTENs on (ADR 0005).
    'notify_channel' => 'boardsync_events',
];
