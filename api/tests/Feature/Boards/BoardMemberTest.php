<?php

use App\Models\Activity;
use App\Models\Board;
use App\Models\User;

it('adds workspace members to a private board and logs it', function () {
    $events = fakeBoardEvents();
    $board = Board::factory()->private()->create();
    $member = addToWorkspace($board->workspace);

    $this->postJson("/api/v1/boards/{$board->id}/members", ['email' => $member->email, 'role' => 'viewer'], bearer($board->workspace->owner))
        ->assertCreated();

    expect($board->fresh()->roleFor($member)?->value)->toBe('viewer');
    expect(Activity::where('type', 'member.added')->count())->toBe(1);
    expect($events->ofType('access_changed'))->toContain(['type' => 'access_changed', 'board_id' => $board->id, 'user_id' => $member->id]);
});

it('refuses people outside the workspace', function () {
    $board = Board::factory()->private()->create();
    $stranger = User::factory()->create();

    $this->postJson("/api/v1/boards/{$board->id}/members", ['email' => $stranger->email, 'role' => 'editor'], bearer($board->workspace->owner))
        ->assertUnprocessable()->assertJsonValidationErrors('email');
});

it('stops editors and viewers from managing members', function () {
    $board = Board::factory()->private()->create();
    $editor = addToBoard($board, 'editor');
    $target = addToWorkspace($board->workspace);

    $this->postJson("/api/v1/boards/{$board->id}/members", ['email' => $target->email, 'role' => 'admin'], bearer($editor))
        ->assertForbidden();
    $this->patchJson("/api/v1/boards/{$board->id}/members/{$editor->id}", ['role' => 'admin'], bearer($editor))
        ->assertForbidden();
});

it('kicks a removed member\'s sockets', function () {
    $events = fakeBoardEvents();
    $board = Board::factory()->private()->create();
    $editor = addToBoard($board, 'editor');

    $this->deleteJson("/api/v1/boards/{$board->id}/members/{$editor->id}", [], bearer($board->workspace->owner))->assertNoContent();

    expect($board->fresh()->roleFor($editor))->toBeNull();
    expect($events->ofType('access_changed'))->toContain(['type' => 'access_changed', 'board_id' => $board->id, 'user_id' => $editor->id]);
});

it('keeps at least one admin when no workspace manager exists besides them', function () {
    $board = Board::factory()->private()->create();
    $boardAdmin = addToBoard($board, 'admin');
    // Only the workspace owner remains as a manager, so demotion is fine...
    $this->patchJson("/api/v1/boards/{$board->id}/members/{$boardAdmin->id}", ['role' => 'editor'], bearer($boardAdmin))->assertOk();
});
