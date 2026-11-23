<?php

namespace App\Http\Controllers\Api\V1;

use App\Http\Controllers\Controller;
use App\Http\Resources\BoardResource;
use App\Models\Board;
use App\Models\Workspace;
use App\Realtime\ActivityLog;
use App\Realtime\BoardEvents;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Http\Response;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Gate;
use Illuminate\Validation\Rule;

class BoardController extends Controller
{
    public function store(Request $request, Workspace $workspace): JsonResponse
    {
        Gate::authorize('createBoard', $workspace);
        $data = $request->validate([
            'name' => ['required', 'string', 'min:1', 'max:80'],
            'visibility' => ['sometimes', Rule::in([Board::VISIBILITY_WORKSPACE, Board::VISIBILITY_PRIVATE])],
        ]);

        $board = DB::transaction(function () use ($data, $workspace, $request) {
            $board = Board::create([
                'workspace_id' => $workspace->id,
                'name' => trim($data['name']),
                'visibility' => $data['visibility'] ?? Board::VISIBILITY_WORKSPACE,
                'created_by' => $request->user()->id,
            ]);
            // The creator administers the board even if it is private.
            $board->members()->attach($request->user()->id, ['role' => 'admin']);

            return $board;
        });

        return (new BoardResource($board->load('workspace')))->response()->setStatusCode(201);
    }

    public function show(Board $board): BoardResource
    {
        Gate::authorize('view', $board);

        return new BoardResource($board);
    }

    public function update(Request $request, Board $board, BoardEvents $events, ActivityLog $log): BoardResource
    {
        Gate::authorize('manage', $board);
        $data = $request->validate([
            'name' => ['sometimes', 'string', 'min:1', 'max:80'],
            'visibility' => ['sometimes', Rule::in([Board::VISIBILITY_WORKSPACE, Board::VISIBILITY_PRIVATE])],
            'archived' => ['sometimes', 'boolean'],
        ]);

        DB::transaction(function () use ($data, $board, $events, $log, $request) {
            if (isset($data['name']) && trim($data['name']) !== $board->name) {
                $log->record($board, $request->user(), 'board.renamed', null, ['from' => $board->name, 'to' => trim($data['name'])]);
                $board->name = trim($data['name']);
            }
            if (isset($data['visibility']) && $data['visibility'] !== $board->visibility) {
                $board->visibility = $data['visibility'];
                $log->record($board, $request->user(), 'board.visibility_changed', null, ['to' => $data['visibility']]);
                // Everyone re-authorizes; the API decides who still gets in.
                $events->accessChanged($board->id);
            }
            if (array_key_exists('archived', $data)) {
                $board->archived_at = $data['archived'] ? ($board->archived_at ?? now()) : null;
                $events->accessChanged($board->id);
            }
            $board->save();
        });

        $board->forgetRoles();

        return new BoardResource($board);
    }

    public function destroy(Board $board, BoardEvents $events): Response
    {
        Gate::authorize('manage', $board);

        DB::transaction(function () use ($board, $events) {
            $events->boardDeleted($board->id);
            $board->delete();
        });

        return response()->noContent();
    }
}
