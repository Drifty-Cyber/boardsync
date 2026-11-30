<?php

namespace App\Http\Middleware;

use Closure;
use Illuminate\Http\Request;
use Symfony\Component\HttpFoundation\Response;

/**
 * Per-IP rate limits need the browser's address, but on hosted deployments the
 * web server (Vercel) calls the API from shared, changing egress addresses that
 * cannot be listed in TRUSTED_PROXIES. The web server therefore proves itself
 * with a shared secret and names the browser's address in a header.
 *
 * Without a configured secret, or with a wrong one, both headers are stripped
 * and the request keeps its real peer address, so clients cannot choose theirs.
 */
class ClientIpFromWeb
{
    public const SECRET_HEADER = 'X-Boardsync-Proxy-Secret';

    public const IP_HEADER = 'X-Boardsync-Client-Ip';

    public function handle(Request $request, Closure $next): Response
    {
        $secret = (string) config('boardsync.web_proxy_secret');
        $given = (string) $request->headers->get(self::SECRET_HEADER, '');
        $ip = (string) $request->headers->get(self::IP_HEADER, '');

        $request->headers->remove(self::SECRET_HEADER);
        $request->headers->remove(self::IP_HEADER);

        if ($secret !== '' && $given !== '' && hash_equals($secret, $given)
            && filter_var($ip, FILTER_VALIDATE_IP) !== false) {
            // The header replaces the peer address; forwarding headers no longer apply.
            $request->server->set('REMOTE_ADDR', $ip);
            $request->headers->remove('X-Forwarded-For');
        }

        return $next($request);
    }
}
