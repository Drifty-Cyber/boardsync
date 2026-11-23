<?php

namespace App\Http\Controllers\Api\V1;

use App\Enums\BoardRole;
use App\Http\Controllers\Controller;
use App\Models\Board;
use App\Models\RealtimeTicket;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\Gate;

/**
 * Issues single-use tickets the real-time server consumes on upgrade (ADR 0004).
 */
class RealtimeTicketController extends Controller
{
    public function store(Request $request, Board $board): JsonResponse
    {
        Gate::authorize('view', $board);
        $user = $request->user();

        $role = $board->roleFor($user);
        // Archived boards stay readable but nobody can change them.
        if ($board->archived_at !== null) {
            $role = BoardRole::Viewer;
        }

        $ticket = bin2hex(random_bytes(32));
        $expiresAt = now()->addSeconds((int) config('boardsync.realtime_ticket_ttl_seconds'));

        RealtimeTicket::create([
            'token_hash' => hash('sha256', $ticket),
            'board_id' => $board->id,
            'user_id' => $user->id,
            'user_name' => mb_substr($user->name, 0, 80),
            'role' => $role->value,
            'expires_at' => $expiresAt,
        ]);

        return response()->json([
            'ticket' => $ticket,
            'expires_at' => $expiresAt->toIso8601String(),
            'role' => $role->value,
            'user' => ['id' => $user->id, 'name' => $user->name],
        ], 201);
    }
}
