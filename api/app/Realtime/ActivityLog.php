<?php

namespace App\Realtime;

use App\Models\Activity;
use App\Models\Board;
use App\Models\User;

/**
 * Activity written by the API (membership, board settings, comments).
 * Card and list activity is derived by the real-time server from document changes.
 */
class ActivityLog
{
    public function __construct(private readonly BoardEvents $events) {}

    /**
     * @param  array<string, mixed>  $data
     */
    public function record(Board $board, ?User $actor, string $type, ?string $subjectId = null, array $data = []): Activity
    {
        $activity = Activity::create([
            'board_id' => $board->id,
            'user_id' => $actor?->id,
            'type' => $type,
            'subject_id' => $subjectId,
            'data' => $data,
        ]);

        $this->events->activityAdded($board->id, $activity->id);

        return $activity;
    }
}
