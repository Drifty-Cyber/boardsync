<?php

namespace App\Realtime;

use Illuminate\Support\Facades\DB;

/**
 * Signals the real-time server through PostgreSQL NOTIFY (ADR 0005).
 * Sent after commit so the real-time server never acts on rolled-back state.
 */
class BoardEvents
{
    /** Membership or visibility changed: sockets close and must re-authorize. */
    public function accessChanged(string $boardId, ?int $userId = null): void
    {
        $this->send(['type' => 'access_changed', 'board_id' => $boardId, 'user_id' => $userId]);
    }

    public function boardDeleted(string $boardId): void
    {
        $this->send(['type' => 'board_deleted', 'board_id' => $boardId]);
    }

    /** Tells open boards to refetch comments for one card. */
    public function commentsChanged(string $boardId, string $cardId): void
    {
        $this->send(['type' => 'comments_changed', 'board_id' => $boardId, 'card_id' => $cardId]);
    }

    public function activityAdded(string $boardId, int $activityId): void
    {
        $this->send(['type' => 'activity_added', 'board_id' => $boardId, 'activity_id' => $activityId]);
    }

    /**
     * @param  array<string, mixed>  $payload
     */
    protected function send(array $payload): void
    {
        $json = json_encode($payload, JSON_THROW_ON_ERROR);

        DB::afterCommit(function () use ($json) {
            DB::select('select pg_notify(?, ?)', [config('boardsync.notify_channel'), $json]);
        });
    }
}
