<?php

namespace App\Http\Controllers\Api\V1;

use App\Enums\WorkspaceRole;
use App\Http\Controllers\Controller;
use App\Models\User;
use App\Models\Workspace;
use App\Realtime\BoardEvents;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Http\Response;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Gate;
use Illuminate\Validation\Rule;
use Illuminate\Validation\ValidationException;

class WorkspaceMemberController extends Controller
{
    public function index(Workspace $workspace): JsonResponse
    {
        Gate::authorize('view', $workspace);

        $members = $workspace->members()->orderBy('name')->get();

        return response()->json([
            'data' => $members->map(fn (User $u) => [
                'id' => $u->id,
                'name' => $u->name,
                'email' => $u->email,
                'role' => $u->pivot->role,
            ])->values(),
        ]);
    }

    public function store(Request $request, Workspace $workspace, BoardEvents $events): JsonResponse
    {
        Gate::authorize('manageMembers', $workspace);
        $data = $request->validate([
            'email' => ['required', 'string', 'email', 'max:254'],
            'role' => ['required', Rule::in([WorkspaceRole::Admin->value, WorkspaceRole::Member->value])],
        ]);
        $this->ensureCanGrant($request->user(), $workspace, WorkspaceRole::from($data['role']));

        $user = User::where('email', mb_strtolower(trim($data['email'])))->first();
        if (! $user) {
            throw ValidationException::withMessages(['email' => 'No Boardsync account uses that email. Ask them to sign up first.']);
        }
        if ($workspace->roleOf($user) !== null) {
            throw ValidationException::withMessages(['email' => 'That person is already a member.']);
        }

        $workspace->members()->attach($user->id, ['role' => $data['role']]);
        $this->notifyBoards($workspace, $user->id, $events);

        return response()->json(['data' => ['id' => $user->id, 'name' => $user->name, 'email' => $user->email, 'role' => $data['role']]], 201);
    }

    public function update(Request $request, Workspace $workspace, User $user, BoardEvents $events): JsonResponse
    {
        Gate::authorize('manageMembers', $workspace);
        $data = $request->validate([
            'role' => ['required', Rule::in([WorkspaceRole::Admin->value, WorkspaceRole::Member->value])],
        ]);

        $current = $workspace->roleOf($user) ?? abort(404);
        if ($current === WorkspaceRole::Owner) {
            abort(422, 'The owner\'s role cannot be changed.');
        }
        $this->ensureCanGrant($request->user(), $workspace, WorkspaceRole::from($data['role']));
        if ($current === WorkspaceRole::Admin) {
            $this->ensureCanGrant($request->user(), $workspace, WorkspaceRole::Admin);
        }

        $workspace->members()->updateExistingPivot($user->id, ['role' => $data['role']]);
        $this->notifyBoards($workspace, $user->id, $events);

        return response()->json(['data' => ['id' => $user->id, 'role' => $data['role']]]);
    }

    /** Managers remove others; anyone but the owner may leave. */
    public function destroy(Request $request, Workspace $workspace, User $user, BoardEvents $events): Response
    {
        $actor = $request->user();
        $target = $workspace->roleOf($user) ?? abort(404);

        if ($actor->id !== $user->id) {
            Gate::authorize('manageMembers', $workspace);
            if ($target === WorkspaceRole::Admin) {
                $this->ensureCanGrant($actor, $workspace, WorkspaceRole::Admin);
            }
        } elseif (! Gate::allows('view', $workspace)) {
            abort(403);
        }
        if ($target === WorkspaceRole::Owner) {
            abort(422, 'The owner cannot be removed.');
        }

        DB::transaction(function () use ($workspace, $user, $events) {
            $boardIds = $workspace->boards()->pluck('id');
            DB::table('board_members')->whereIn('board_id', $boardIds)->where('user_id', $user->id)->delete();
            $workspace->members()->detach($user->id);
            $this->notifyBoards($workspace, $user->id, $events);
        });

        return response()->noContent();
    }

    /** Only the owner hands out or takes away admin rights. */
    private function ensureCanGrant(User $actor, Workspace $workspace, WorkspaceRole $role): void
    {
        if ($role === WorkspaceRole::Admin && $workspace->roleOf($actor) !== WorkspaceRole::Owner) {
            abort(403, 'Only the owner can manage admins.');
        }
    }

    private function notifyBoards(Workspace $workspace, int $userId, BoardEvents $events): void
    {
        foreach ($workspace->boards()->pluck('id') as $boardId) {
            $events->accessChanged($boardId, $userId);
        }
    }
}
