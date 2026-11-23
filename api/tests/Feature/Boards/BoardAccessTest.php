<?php

use App\Models\Board;
use App\Models\User;
use App\Models\Workspace;

it('computes the effective role from workspace and board membership', function () {
    $workspace = Workspace::factory()->create();
    $open = Board::factory()->for($workspace)->create();
    $private = Board::factory()->for($workspace)->private()->create();

    $admin = addToWorkspace($workspace, 'admin');
    $member = addToWorkspace($workspace);
    $viewer = addToWorkspace($workspace);
    addToBoard($private, 'viewer', $viewer);
    $outsider = User::factory()->create();

    expect($open->roleFor($workspace->owner)?->value)->toBe('admin')
        ->and($private->roleFor($admin)?->value)->toBe('admin')
        ->and($open->roleFor($member)?->value)->toBe('editor')
        ->and($private->roleFor($member))->toBeNull()
        ->and($private->roleFor($viewer)?->value)->toBe('viewer')
        ->and($open->roleFor($outsider))->toBeNull();
});

it('picks the highest role when several apply', function () {
    $workspace = Workspace::factory()->create();
    $open = Board::factory()->for($workspace)->create();
    $member = addToWorkspace($workspace);
    addToBoard($open, 'viewer', $member);

    // Workspace visibility gives editor, which beats the explicit viewer row.
    expect($open->roleFor($member)?->value)->toBe('editor');
});

it('ignores board rows for people no longer in the workspace', function () {
    $workspace = Workspace::factory()->create();
    $private = Board::factory()->for($workspace)->private()->create();
    $ghost = User::factory()->create();
    $private->members()->attach($ghost->id, ['role' => 'admin']);

    expect($private->roleFor($ghost))->toBeNull();
});

it('creates boards for workspace members with the creator as board admin', function () {
    $workspace = Workspace::factory()->create();
    $member = addToWorkspace($workspace);

    $id = $this->postJson("/api/v1/workspaces/{$workspace->id}/boards", ['name' => 'Roadmap', 'visibility' => 'private'], bearer($member))
        ->assertCreated()
        ->assertJsonPath('data.my_role', 'admin')
        ->json('data.id');

    expect(Board::find($id)->roleFor($member)?->value)->toBe('admin');
});

it('refuses board creation in someone else\'s workspace', function () {
    $workspace = Workspace::factory()->create();

    $this->postJson("/api/v1/workspaces/{$workspace->id}/boards", ['name' => 'X'], bearer(User::factory()->create()))
        ->assertNotFound();
});

it('returns 404 for private boards you are not on, and for malformed ids', function () {
    $board = Board::factory()->private()->create();
    $member = addToWorkspace($board->workspace);

    $this->getJson("/api/v1/boards/{$board->id}", bearer($member))->assertNotFound();
    $this->getJson("/api/v1/boards/{$board->id}/activity", bearer($member))->assertNotFound();
    $this->getJson("/api/v1/boards/{$board->id}/members", bearer($member))->assertNotFound();
    $this->getJson('/api/v1/boards/not-a-uuid', bearer($member))->assertNotFound();
});

it('lets only board admins rename, change visibility or delete', function () {
    $events = fakeBoardEvents();
    $board = Board::factory()->create();
    $editor = addToWorkspace($board->workspace);

    $this->patchJson("/api/v1/boards/{$board->id}", ['name' => 'Mine now'], bearer($editor))->assertForbidden();
    $this->deleteJson("/api/v1/boards/{$board->id}", [], bearer($editor))->assertForbidden();

    $this->patchJson("/api/v1/boards/{$board->id}", ['visibility' => 'private'], bearer($board->workspace->owner))
        ->assertOk()->assertJsonPath('data.visibility', 'private');

    // Visibility changes force everyone on the board to re-authorize.
    expect($events->ofType('access_changed'))->toContain(['type' => 'access_changed', 'board_id' => $board->id, 'user_id' => null]);
    expect($board->fresh()->roleFor($editor))->toBeNull();
});

it('announces board deletion to the real-time server', function () {
    $events = fakeBoardEvents();
    $board = Board::factory()->create();

    $this->deleteJson("/api/v1/boards/{$board->id}", [], bearer($board->workspace->owner))->assertNoContent();

    expect($events->ofType('board_deleted'))->toBe([['type' => 'board_deleted', 'board_id' => $board->id]]);
});
