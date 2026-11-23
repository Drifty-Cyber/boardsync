<?php

use App\Models\User;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Tests\TestCase;

pest()->extend(TestCase::class)
    ->use(RefreshDatabase::class)
    ->in('Feature');

/**
 * Acts as the user with a real Sanctum token header, like the web app does.
 *
 * @return array<string, string>
 */
function bearer(User $user): array
{
    return ['Authorization' => 'Bearer '.$user->createToken('test', ['*'], now()->addDay())->plainTextToken];
}

require_once __DIR__.'/Support/boards.php';
