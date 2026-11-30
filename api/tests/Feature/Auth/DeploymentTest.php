<?php

use App\Http\Middleware\ClientIpFromWeb;
use Illuminate\Support\Facades\DB;
use Illuminate\Testing\TestResponse;

/*
 * Settings used by the hosted deployment (docs/deploy-render-vercel.md).
 */

const WEB_SECRET = 'test-secret-0123456789abcdefghijklmnopqrstuvwxyz';

function registerAs(string $email, array $headers): TestResponse
{
    return test()->withHeaders($headers)->postJson('/api/v1/auth/register', [
        'name' => 'Ada',
        'email' => $email,
        'password' => 'correct-horse-42',
        'device_name' => 'web',
    ]);
}

it('counts per-IP limits against the browser address the web server vouches for', function () {
    config(['boardsync.web_proxy_secret' => WEB_SECRET]);
    $as = fn (string $ip) => [ClientIpFromWeb::SECRET_HEADER => WEB_SECRET, ClientIpFromWeb::IP_HEADER => $ip];

    for ($i = 0; $i < 10; $i++) {
        registerAs("a{$i}@example.com", $as('203.0.113.1'))->assertCreated();
    }
    registerAs('a-more@example.com', $as('203.0.113.1'))->assertTooManyRequests();

    // Another browser behind the same web server has its own budget.
    registerAs('b@example.com', $as('203.0.113.2'))->assertCreated();
});

it('ignores the client address header without the right secret', function () {
    config(['boardsync.web_proxy_secret' => WEB_SECRET]);

    for ($i = 0; $i < 10; $i++) {
        registerAs("c{$i}@example.com", [ClientIpFromWeb::SECRET_HEADER => 'wrong', ClientIpFromWeb::IP_HEADER => "198.51.100.{$i}"])->assertCreated();
    }
    // Each forged address was ignored, so all ten counted against the real peer.
    registerAs('c-more@example.com', [ClientIpFromWeb::IP_HEADER => '198.51.100.99'])->assertTooManyRequests();
});

it('ignores the client address header when no secret is configured, or it is too short', function () {
    config(['boardsync.web_proxy_secret' => '']);
    for ($i = 0; $i < 10; $i++) {
        registerAs("d{$i}@example.com", [ClientIpFromWeb::SECRET_HEADER => '', ClientIpFromWeb::IP_HEADER => "192.0.2.{$i}"])->assertCreated();
    }
    registerAs('d-more@example.com', [ClientIpFromWeb::IP_HEADER => '192.0.2.200'])->assertTooManyRequests();
});

it('rejects a vouched address that is not an IP', function () {
    config(['boardsync.web_proxy_secret' => WEB_SECRET]);
    for ($i = 0; $i < 10; $i++) {
        registerAs("e{$i}@example.com", [ClientIpFromWeb::SECRET_HEADER => WEB_SECRET, ClientIpFromWeb::IP_HEADER => "not-an-ip-{$i}"])->assertCreated();
    }
    registerAs('e-more@example.com', [ClientIpFromWeb::SECRET_HEADER => WEB_SECRET, ClientIpFromWeb::IP_HEADER => 'nope'])->assertTooManyRequests();
});

it('answers CORS preflights only for the configured frontend origin', function () {
    $allowed = config('cors.allowed_origins')[0];

    $this->withHeaders(['Origin' => $allowed, 'Access-Control-Request-Method' => 'POST'])
        ->options('/api/v1/auth/login')
        ->assertHeader('Access-Control-Allow-Origin', $allowed);

    // A foreign origin is never echoed back, so browsers refuse the response.
    $foreign = $this->withHeaders(['Origin' => 'https://evil.example', 'Access-Control-Request-Method' => 'POST'])
        ->options('/api/v1/auth/login');
    expect($foreign->headers->get('Access-Control-Allow-Origin'))->not->toBe('https://evil.example')
        ->and($foreign->headers->get('Access-Control-Allow-Origin'))->not->toBe('*')
        ->and($foreign->headers->get('Access-Control-Allow-Credentials'))->toBeNull();
});

it('creates the configured schema without touching anything else', function () {
    config(['database.connections.pgsql.search_path' => 'boardsync_schema_check,public']);
    $this->artisan('boardsync:ensure-schema')->assertSuccessful();
    $this->artisan('boardsync:ensure-schema')->assertSuccessful(); // idempotent

    expect(DB::scalar("select count(*) from information_schema.schemata where schema_name = 'boardsync_schema_check'"))->toBe(1);
});

it('refuses schema names that would need quoting', function () {
    config(['database.connections.pgsql.search_path' => 'evil"; drop table users; --']);
    $this->artisan('boardsync:ensure-schema')->assertFailed();
});
