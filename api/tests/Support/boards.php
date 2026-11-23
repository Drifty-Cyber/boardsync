<?php

use App\Models\Board;
use App\Models\User;
use App\Models\Workspace;
use App\Realtime\BoardEvents;
use Illuminate\Support\Facades\DB;

/**
 * Records NOTIFY payloads instead of sending them, so tests can assert what
 * the real-time server would be told.
 */
class FakeBoardEvents extends BoardEvents
{
    /** @var list<array<string, mixed>> */
    public array $sent = [];

    protected function send(array $payload): void
    {
        $this->sent[] = $payload;
    }

    /**
     * @return list<array<string, mixed>>
     */
    public function ofType(string $type): array
    {
        return array_values(array_filter($this->sent, fn ($p) => $p['type'] === $type));
    }
}

function fakeBoardEvents(): FakeBoardEvents
{
    $fake = new FakeBoardEvents;
    app()->instance(BoardEvents::class, $fake);

    return $fake;
}

function addToWorkspace(Workspace $workspace, string $role = 'member', ?User $user = null): User
{
    $user ??= User::factory()->create();
    $workspace->members()->attach($user->id, ['role' => $role]);

    return $user;
}

function addToBoard(Board $board, string $role, ?User $user = null): User
{
    $user ??= addToWorkspace($board->workspace);
    $board->members()->attach($user->id, ['role' => $role]);

    return $user;
}

function projectCard(Board $board, string $cardId, string $title = 'A card'): void
{
    DB::table('board_cards')->insert([
        'id' => $cardId,
        'board_id' => $board->id,
        'list_id' => null,
        'title' => $title,
        'position' => 'a0',
        'archived' => false,
    ]);
}
