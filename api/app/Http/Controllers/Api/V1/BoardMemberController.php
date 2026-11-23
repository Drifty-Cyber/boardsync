<?php

namespace App\Http\Controllers\Api\V1;

use App\Enums\BoardRole;
use App\Http\Controllers\Controller;
use App\Models\Board;
use App\Models\User;
use App\Realtime\ActivityLog;
use App\Realtime\BoardEvents;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Http\Response;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Gate;
use Illuminate\Validation\Rule;
use Illuminate\Validation\ValidationException;

/**
 * Explicit board memberships. People must already be in the workspace;
 * workspace admins are board admins everywhere and need no row here.
 */
class BoardMemberController extends Controller
{
    public function index(Board $board): JsonResponse
    {
        Gate::authorize('view', $board);

        $members = $board->members()->orderBy('name')->get();

        return response()->json([
            'data' => $members->map(fn (User $u) => [
                'id' => $u->id,
                'name' => $u->name,
                'role' => $u->pivot->role,
            ])->values(),
        ]);
    }

    public function store(Request $request, Board $board, BoardEvents $events, ActivityLog $log): JsonResponse
    {
        Gate::authorize('manage', $board);
        $data = $request->validate([
            'email' => ['required', 'string', 'email', 'max:254'],
            'role' => ['required', Rule::enum(BoardRole::class)],
        ]);

        $user = User::where('email', mb_strtolower(trim($data['email'])))->first();
        if (! $user || $board->workspace->roleOf($user) === null) {
            throw ValidationException::withMessages(['email' => 'Add them to the workspace first.']);
        }
        if ($board->members()->whereKey($user->id)->exists()) {
            throw ValidationException::withMessages(['email' => 'That person is already on this board.']);
        }

        DB::transaction(function () use ($board, $user, $data, $events, $log, $request) {
            $board->members()->attach($user->id, ['role' => $data['role']]);
            $log->record($board, $request->user(), 'member.added', (string) $user->id, ['name' => $user->name, 'role' => $data['role']]);
            $events->accessChanged($board->id, $user->id);
        });

        return response()->json(['data' => ['id' => $user->id, 'name' => $user->name, 'role' => $data['role']]], 201);
    }

    public function update(Request $request, Board $board, User $user, BoardEvents $events, ActivityLog $log): JsonResponse
    {
        Gate::authorize('manage', $board);
        $data = $request->validate(['role' => ['required', Rule::enum(BoardRole::class)]]);

        if (! $board->members()->whereKey($user->id)->exists()) {
            abort(404);
        }
        $this->ensureAnotherAdminRemains($board, $user, $data['role']);

        DB::transaction(function () use ($board, $user, $data, $events, $log, $request) {
            $board->members()->updateExistingPivot($user->id, ['role' => $data['role']]);
            $log->record($board, $request->user(), 'member.role_changed', (string) $user->id, ['name' => $user->name, 'role' => $data['role']]);
            $events->accessChanged($board->id, $user->id);
        });

        return response()->json(['data' => ['id' => $user->id, 'role' => $data['role']]]);
    }

    public function destroy(Request $request, Board $board, User $user, BoardEvents $events, ActivityLog $log): Response
    {
        if ($request->user()->id !== $user->id) {
            Gate::authorize('manage', $board);
        } else {
            Gate::authorize('view', $board);
        }
        if (! $board->members()->whereKey($user->id)->exists()) {
            abort(404);
        }
        $this->ensureAnotherAdminRemains($board, $user, null);

        DB::transaction(function () use ($board, $user, $events, $log, $request) {
            $board->members()->detach($user->id);
            $log->record($board, $request->user(), 'member.removed', (string) $user->id, ['name' => $user->name]);
            $events->accessChanged($board->id, $user->id);
        });

        return response()->noContent();
    }

    /** A private board must never be left without anyone who can manage it. */
    private function ensureAnotherAdminRemains(Board $board, User $user, ?string $newRole): void
    {
        if ($newRole === BoardRole::Admin->value) {
            return;
        }
        $isAdmin = $board->members()->whereKey($user->id)->wherePivot('role', BoardRole::Admin->value)->exists();
        $others = $board->members()->wherePivot('role', BoardRole::Admin->value)->whereKeyNot($user->id)->exists();
        $workspaceManagers = $board->workspace->members()->wherePivotIn('role', ['owner', 'admin'])->whereKeyNot($user->id)->exists();

        if ($isAdmin && ! $others && ! $workspaceManagers) {
            abort(422, 'A board needs at least one admin.');
        }
    }
}
