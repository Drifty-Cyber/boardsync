<?php

namespace App\Http\Controllers\Api\V1;

use App\Enums\WorkspaceRole;
use App\Http\Controllers\Controller;
use App\Http\Resources\BoardResource;
use App\Models\Board;
use App\Models\User;
use App\Models\Workspace;
use App\Realtime\BoardEvents;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Http\Response;
use Illuminate\Support\Collection;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Gate;

class WorkspaceController extends Controller
{
    public function index(Request $request): JsonResponse
    {
        $workspaces = $request->user()->workspaces()->orderBy('workspaces.name')->get();

        return response()->json([
            'data' => $workspaces->map(fn (Workspace $w) => [
                'id' => $w->id,
                'name' => $w->name,
                'my_role' => $w->pivot->role,
            ])->values(),
        ]);
    }

    public function store(Request $request): JsonResponse
    {
        $data = $request->validate(['name' => ['required', 'string', 'min:1', 'max:80']]);
        $user = $request->user();

        $workspace = DB::transaction(function () use ($data, $user) {
            $workspace = Workspace::create(['name' => trim($data['name']), 'owner_id' => $user->id]);
            $workspace->members()->attach($user->id, ['role' => WorkspaceRole::Owner->value]);

            return $workspace;
        });

        return response()->json(['data' => $this->present($workspace, $user)], 201);
    }

    public function show(Request $request, Workspace $workspace): JsonResponse
    {
        Gate::authorize('view', $workspace);

        return response()->json(['data' => $this->present($workspace, $request->user())]);
    }

    public function update(Request $request, Workspace $workspace): JsonResponse
    {
        Gate::authorize('update', $workspace);
        $data = $request->validate(['name' => ['required', 'string', 'min:1', 'max:80']]);
        $workspace->update(['name' => trim($data['name'])]);

        return response()->json(['data' => $this->present($workspace, $request->user())]);
    }

    public function destroy(Workspace $workspace, BoardEvents $events): Response
    {
        Gate::authorize('delete', $workspace);

        DB::transaction(function () use ($workspace, $events) {
            foreach ($workspace->boards()->pluck('id') as $boardId) {
                $events->boardDeleted($boardId);
            }
            $workspace->delete();
        });

        return response()->noContent();
    }

    /**
     * @return array<string, mixed>
     */
    private function present(Workspace $workspace, User $user): array
    {
        $role = $workspace->roleOf($user);

        return [
            'id' => $workspace->id,
            'name' => $workspace->name,
            'my_role' => $role?->value,
            'boards' => BoardResource::collection($this->visibleBoards($workspace, $user, (bool) $role?->canManage()))
                ->resolve(),
        ];
    }

    /**
     * Boards the user can open, without loading boards they cannot see.
     *
     * @return Collection<int, Board>
     */
    private function visibleBoards(Workspace $workspace, User $user, bool $manager): Collection
    {
        $query = $workspace->boards()->whereNull('archived_at')->orderBy('name');

        if (! $manager) {
            $query->where(function ($q) use ($user) {
                $q->where('visibility', Board::VISIBILITY_WORKSPACE)
                    ->orWhereIn('id', fn ($sub) => $sub->select('board_id')->from('board_members')->where('user_id', $user->id));
            });
        }

        return $query->get()->each(fn (Board $board) => $board->setRelation('workspace', $workspace));
    }
}
