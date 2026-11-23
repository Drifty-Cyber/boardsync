<?php

use App\Models\Board;
use App\Models\RealtimeTicket;
use App\Models\User;

it('issues a single-use ticket bound to board, user and role, storing only its hash', function () {
    $board = Board::factory()->create();
    $editor = addToWorkspace($board->workspace);

    $response = $this->postJson("/api/v1/boards/{$board->id}/realtime-ticket", [], bearer($editor))
        ->assertCreated()
        ->assertJsonPath('role', 'editor');

    $ticket = $response->json('ticket');
    expect($ticket)->toMatch('/^[0-9a-f]{64}$/');

    $row = RealtimeTicket::sole();
    expect($row->token_hash)->toBe(hash('sha256', $ticket))
        ->and($row->token_hash)->not->toBe($ticket)
        ->and($row->board_id)->toBe($board->id)
        ->and($row->user_id)->toBe($editor->id)
        ->and($row->role)->toBe('editor')
        ->and($row->used_at)->toBeNull()
        ->and($row->expires_at->diffInSeconds(now(), true))->toBeLessThanOrEqual(61);
});

it('generates a different ticket every time', function () {
    $board = Board::factory()->create();
    $headers = bearer($board->workspace->owner);

    $a = $this->postJson("/api/v1/boards/{$board->id}/realtime-ticket", [], $headers)->json('ticket');
    $b = $this->postJson("/api/v1/boards/{$board->id}/realtime-ticket", [], $headers)->json('ticket');

    expect($a)->not->toBe($b);
});

it('refuses tickets for boards the user cannot see', function () {
    $board = Board::factory()->private()->create();
    $member = addToWorkspace($board->workspace);
    $outsider = User::factory()->create();

    $this->postJson("/api/v1/boards/{$board->id}/realtime-ticket", [], bearer($member))->assertNotFound();
    $this->postJson("/api/v1/boards/{$board->id}/realtime-ticket", [], bearer($outsider))->assertNotFound();
    $this->postJson("/api/v1/boards/{$board->id}/realtime-ticket")->assertUnauthorized();

    expect(RealtimeTicket::count())->toBe(0);
});

it('gives viewers a viewer ticket and archived boards read-only tickets', function () {
    $board = Board::factory()->private()->create();
    $viewer = addToBoard($board, 'viewer');

    $this->postJson("/api/v1/boards/{$board->id}/realtime-ticket", [], bearer($viewer))->assertJsonPath('role', 'viewer');

    $board->update(['archived_at' => now()]);
    $this->postJson("/api/v1/boards/{$board->id}/realtime-ticket", [], bearer($board->workspace->owner))->assertJsonPath('role', 'viewer');
});

it('rate limits ticket issuance per user', function () {
    $board = Board::factory()->create();
    $headers = bearer($board->workspace->owner);

    foreach (range(1, 30) as $_) {
        $this->postJson("/api/v1/boards/{$board->id}/realtime-ticket", [], $headers)->assertCreated();
    }
    $this->postJson("/api/v1/boards/{$board->id}/realtime-ticket", [], $headers)->assertTooManyRequests();
});

it('prunes long-expired tickets', function () {
    $board = Board::factory()->create();
    RealtimeTicket::create([
        'token_hash' => str_repeat('a', 64), 'board_id' => $board->id, 'user_id' => $board->created_by,
        'user_name' => 'x', 'role' => 'admin', 'expires_at' => now()->subHours(2),
    ]);
    RealtimeTicket::create([
        'token_hash' => str_repeat('b', 64), 'board_id' => $board->id, 'user_id' => $board->created_by,
        'user_name' => 'x', 'role' => 'admin', 'expires_at' => now()->addMinute(),
    ]);

    $this->artisan('realtime:prune-tickets')->assertSuccessful();

    expect(RealtimeTicket::pluck('token_hash')->all())->toBe([str_repeat('b', 64)]);
});
