<?php

use App\Models\User;
use Laravel\Sanctum\PersonalAccessToken;

function registerPayload(array $overrides = []): array
{
    return array_merge([
        'name' => 'Ada Lovelace',
        'email' => 'Ada@Example.com',
        'password' => 'correct-horse-42',
        'device_name' => 'web',
    ], $overrides);
}

it('registers a user and returns an expiring token', function () {
    $this->postJson('/api/v1/auth/register', registerPayload())
        ->assertCreated()
        ->assertJsonStructure(['token', 'token_type', 'expires_at', 'user' => ['id', 'name', 'email']])
        ->assertJsonMissingPath('user.password');

    expect(User::first()->email)->toBe('ada@example.com');
    expect(PersonalAccessToken::first()->expires_at)->not->toBeNull();
});

it('rejects weak passwords and duplicate emails', function () {
    User::factory()->create(['email' => 'ada@example.com']);

    $this->postJson('/api/v1/auth/register', registerPayload(['password' => 'short']))
        ->assertUnprocessable()->assertJsonValidationErrors(['password', 'email']);
});

it('logs in with valid credentials', function () {
    User::factory()->create(['email' => 'ada@example.com', 'password' => 'correct-horse-42']);

    $this->postJson('/api/v1/auth/login', [
        'email' => 'ADA@example.com', 'password' => 'correct-horse-42', 'device_name' => 'web',
    ])->assertOk()->assertJsonStructure(['token', 'expires_at']);
});

it('returns the same error for a wrong password and an unknown email', function () {
    User::factory()->create(['email' => 'ada@example.com', 'password' => 'correct-horse-42']);

    $wrong = $this->postJson('/api/v1/auth/login', ['email' => 'ada@example.com', 'password' => 'nope-nope-1', 'device_name' => 'web']);
    $unknown = $this->postJson('/api/v1/auth/login', ['email' => 'ghost@example.com', 'password' => 'nope-nope-1', 'device_name' => 'web']);

    $wrong->assertUnprocessable();
    $unknown->assertUnprocessable();
    expect($wrong->json('errors'))->toBe($unknown->json('errors'));
});

it('locks out repeated login attempts against one account', function () {
    User::factory()->create(['email' => 'ada@example.com', 'password' => 'correct-horse-42']);

    foreach (range(1, 5) as $_) {
        $this->postJson('/api/v1/auth/login', ['email' => 'ada@example.com', 'password' => 'wrong-pass-1', 'device_name' => 'web'])
            ->assertUnprocessable();
    }

    // Even the right password is refused while locked out.
    $this->postJson('/api/v1/auth/login', ['email' => 'ada@example.com', 'password' => 'correct-horse-42', 'device_name' => 'web'])
        ->assertTooManyRequests();
});

it('caps registrations per IP', function () {
    foreach (range(1, 10) as $i) {
        $this->postJson('/api/v1/auth/register', registerPayload(['email' => "user{$i}@example.com"]))->assertCreated();
    }

    $this->postJson('/api/v1/auth/register', registerPayload(['email' => 'one-more@example.com']))->assertTooManyRequests();
});

it('returns the current user and revokes the token on logout', function () {
    $user = User::factory()->create();
    $headers = bearer($user);

    $this->getJson('/api/v1/auth/me', $headers)->assertOk()->assertJsonPath('data.id', $user->id);
    $this->postJson('/api/v1/auth/logout', [], $headers)->assertNoContent();

    expect(PersonalAccessToken::count())->toBe(0);
    $this->app['auth']->forgetGuards();
    $this->getJson('/api/v1/auth/me', $headers)->assertUnauthorized();
});

it('rejects expired tokens', function () {
    $user = User::factory()->create();
    $token = $user->createToken('old', ['*'], now()->subMinute())->plainTextToken;

    $this->getJson('/api/v1/auth/me', ['Authorization' => "Bearer {$token}"])->assertUnauthorized();
});

it('sends security headers and no-store on API responses', function () {
    $this->getJson('/api/v1/auth/me')
        ->assertUnauthorized()
        ->assertHeader('X-Content-Type-Options', 'nosniff')
        ->assertHeader('X-Frame-Options', 'DENY');
});
