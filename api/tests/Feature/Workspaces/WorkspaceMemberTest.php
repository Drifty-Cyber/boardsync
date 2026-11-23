<?php

use App\Models\Board;
use App\Models\User;
use App\Models\Workspace;

it('lets managers add existing users by email', function () {
    $events = fakeBoardEvents();
    $workspace = Workspace::factory()->create();
    $board = Board::factory()->for($workspace)->create();
    $newbie = User::factory()->create(['email' => 'new@example.com']);

    $this->postJson("/api/v1/workspaces/{$workspace->id}/members", ['email' => 'NEW@example.com', 'role' => 'member'], bearer($workspace->owner))
        ->assertCreated();

    expect($workspace->roleOf($newbie)?->value)->toBe('member');
    expect($events->ofType('access_changed'))->toContain(['type' => 'access_changed', 'board_id' => $board->id, 'user_id' => $newbie->id]);
});

it('refuses members who try to add people', function () {
    $workspace = Workspace::factory()->create();
    $member = addToWorkspace($workspace);
    User::factory()->create(['email' => 'friend@example.com']);

    $this->postJson("/api/v1/workspaces/{$workspace->id}/members", ['email' => 'friend@example.com', 'role' => 'member'], bearer($member))
        ->assertForbidden();
});

it('only lets the owner create or demote admins', function () {
    $workspace = Workspace::factory()->create();
    $admin = addToWorkspace($workspace, 'admin');
    $otherAdmin = addToWorkspace($workspace, 'admin');
    User::factory()->create(['email' => 'x@example.com']);

    $this->postJson("/api/v1/workspaces/{$workspace->id}/members", ['email' => 'x@example.com', 'role' => 'admin'], bearer($admin))
        ->assertForbidden();
    $this->patchJson("/api/v1/workspaces/{$workspace->id}/members/{$otherAdmin->id}", ['role' => 'member'], bearer($admin))
        ->assertForbidden();
    $this->patchJson("/api/v1/workspaces/{$workspace->id}/members/{$otherAdmin->id}", ['role' => 'member'], bearer($workspace->owner))
        ->assertOk();
});

it('never allows owner to be demoted, removed or granted', function () {
    $workspace = Workspace::factory()->create();
    $admin = addToWorkspace($workspace, 'admin');

    $this->patchJson("/api/v1/workspaces/{$workspace->id}/members/{$workspace->owner_id}", ['role' => 'member'], bearer($admin))
        ->assertStatus(422);
    $this->deleteJson("/api/v1/workspaces/{$workspace->id}/members/{$workspace->owner_id}", [], bearer($admin))
        ->assertStatus(422);
    $this->postJson("/api/v1/workspaces/{$workspace->id}/members", ['email' => 'a@b.co', 'role' => 'owner'], bearer($workspace->owner))
        ->assertUnprocessable();
});

it('removes a member from every board in the workspace and kicks their sockets', function () {
    $events = fakeBoardEvents();
    $workspace = Workspace::factory()->create();
    $private = Board::factory()->for($workspace)->private()->create();
    $member = addToWorkspace($workspace);
    addToBoard($private, 'editor', $member);

    $this->deleteJson("/api/v1/workspaces/{$workspace->id}/members/{$member->id}", [], bearer($workspace->owner))
        ->assertNoContent();

    expect($private->members()->whereKey($member->id)->exists())->toBeFalse();
    expect($private->fresh()->roleFor($member))->toBeNull();
    expect($events->ofType('access_changed'))->toContain(['type' => 'access_changed', 'board_id' => $private->id, 'user_id' => $member->id]);
});

it('lets members leave on their own', function () {
    $workspace = Workspace::factory()->create();
    $member = addToWorkspace($workspace);

    $this->deleteJson("/api/v1/workspaces/{$workspace->id}/members/{$member->id}", [], bearer($member))->assertNoContent();
    expect($workspace->roleOf($member))->toBeNull();
});

it('rate limits adding members, which could be used to probe emails', function () {
    $workspace = Workspace::factory()->create();
    $headers = bearer($workspace->owner);

    foreach (range(1, 10) as $i) {
        $this->postJson("/api/v1/workspaces/{$workspace->id}/members", ['email' => "nobody{$i}@example.com", 'role' => 'member'], $headers)
            ->assertUnprocessable();
    }
    $this->postJson("/api/v1/workspaces/{$workspace->id}/members", ['email' => 'nobody11@example.com', 'role' => 'member'], $headers)
        ->assertTooManyRequests();
});
