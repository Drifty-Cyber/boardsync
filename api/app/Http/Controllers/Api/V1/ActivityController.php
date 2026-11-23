<?php

namespace App\Http\Controllers\Api\V1;

use App\Http\Controllers\Controller;
use App\Models\Activity;
use App\Models\Board;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\Gate;

class ActivityController extends Controller
{
    public function index(Request $request, Board $board): JsonResponse
    {
        Gate::authorize('view', $board);
        $data = $request->validate([
            'before' => ['sometimes', 'integer', 'min:1'],
            'card_id' => ['sometimes', 'uuid'],
        ]);

        $query = Activity::query()
            ->where('board_id', $board->id)
            ->with('user:id,name')
            ->orderByDesc('id')
            ->limit(50);

        if (isset($data['before'])) {
            $query->where('id', '<', $data['before']);
        }
        if (isset($data['card_id'])) {
            $query->where('subject_id', $data['card_id']);
        }

        $items = $query->get();

        return response()->json([
            'data' => $items->map(fn (Activity $a) => [
                'id' => $a->id,
                'type' => $a->type,
                'subject_id' => $a->subject_id,
                'data' => $a->data,
                'user' => $a->user ? ['id' => $a->user->id, 'name' => $a->user->name] : null,
                'created_at' => $a->created_at?->toIso8601String(),
            ])->values(),
            'next_before' => $items->count() === 50 ? $items->last()->id : null,
        ]);
    }
}
