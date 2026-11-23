<?php

use App\Models\Board;
use App\Models\User;
use App\Models\Workspace;

it('creates a workspace owned by the creator', function () {
    $user = User::factory()->create();

    $this->postJson('/api/v1/workspaces', ['name' => '  Acme  '], bearer($user))
        ->assertCreated()
        ->assertJsonPath('data.name', 'Acme')
        ->assertJsonPath('data.my_role', 'owner');

    expect(Workspace::first()->roleOf($user)?->value)->toBe('owner');
});

it('requires authentication', function () {
    $this->getJson('/api/v1/workspaces')->assertUnauthorized();
    $this->postJson('/api/v1/workspaces', ['name' => 'x'])->assertUnauthorized();
});

it('lists only workspaces the user belongs to', function () {
    $mine = Workspace::factory()->create();
    Workspace::factory()->create();

    $this->getJson('/api/v1/workspaces', bearer($mine->owner))
        ->assertOk()
        ->assertJsonCount(1, 'data')
        ->assertJsonPath('data.0.id', $mine->id);
});

it('hides workspaces from outsiders as not found', function () {
    $workspace = Workspace::factory()->create();
    $outsider = User::factory()->create();

    $this->getJson("/api/v1/workspaces/{$workspace->id}", bearer($outsider))->assertNotFound();
    $this->patchJson("/api/v1/workspaces/{$workspace->id}", ['name' => 'Hacked'], bearer($outsider))->assertNotFound();
    $this->deleteJson("/api/v1/workspaces/{$workspace->id}", [], bearer($outsider))->assertNotFound();
});

it('shows members only the boards they may open', function () {
    $workspace = Workspace::factory()->create();
    $open = Board::factory()->for($workspace)->create(['name' => 'Open']);
    $secret = Board::factory()->for($workspace)->private()->create(['name' => 'Secret']);
    $invited = Board::factory()->for($workspace)->private()->create(['name' => 'Invited']);
    $member = addToWorkspace($workspace);
    addToBoard($invited, 'viewer', $member);

    $names = collect($this->getJson("/api/v1/workspaces/{$workspace->id}", bearer($member))->assertOk()->json('data.boards'))
        ->pluck('name')->all();

    expect($names)->toEqualCanonicalizing(['Open', 'Invited'])->not->toContain('Secret');

    // Owners administer everything.
    $ownerNames = collect($this->getJson("/api/v1/workspaces/{$workspace->id}", bearer($workspace->owner))->json('data.boards'))->pluck('name');
    expect($ownerNames)->toContain('Secret');
});

it('lets only managers rename and only the owner delete', function () {
    $workspace = Workspace::factory()->create();
    $member = addToWorkspace($workspace);
    $admin = addToWorkspace($workspace, 'admin');

    $this->patchJson("/api/v1/workspaces/{$workspace->id}", ['name' => 'X'], bearer($member))->assertForbidden();
    $this->patchJson("/api/v1/workspaces/{$workspace->id}", ['name' => 'Renamed'], bearer($admin))->assertOk();
    $this->deleteJson("/api/v1/workspaces/{$workspace->id}", [], bearer($admin))->assertForbidden();
});

it('tells the real-time server every board is gone when a workspace is deleted', function () {
    $events = fakeBoardEvents();
    $workspace = Workspace::factory()->create();
    $boards = Board::factory()->for($workspace)->count(2)->create();

    $this->deleteJson("/api/v1/workspaces/{$workspace->id}", [], bearer($workspace->owner))->assertNoContent();

    expect(collect($events->ofType('board_deleted'))->pluck('board_id')->all())
        ->toEqualCanonicalizing($boards->pluck('id')->all());
    expect(Board::count())->toBe(0);
});

it('validates workspace names', function () {
    $user = User::factory()->create();

    $this->postJson('/api/v1/workspaces', ['name' => str_repeat('a', 81)], bearer($user))->assertUnprocessable();
    $this->postJson('/api/v1/workspaces', ['name' => ['array']], bearer($user))->assertUnprocessable();
});
