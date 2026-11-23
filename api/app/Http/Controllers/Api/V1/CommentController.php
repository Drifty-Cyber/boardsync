<?php

namespace App\Http\Controllers\Api\V1;

use App\Http\Controllers\Controller;
use App\Models\Board;
use App\Models\Comment;
use App\Realtime\ActivityLog;
use App\Realtime\BoardEvents;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Http\Response;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Gate;
use Illuminate\Support\Str;

class CommentController extends Controller
{
    public function index(Board $board, string $card): JsonResponse
    {
        Gate::authorize('view', $board);
        $this->ensureCardOnBoard($board, $card);

        $comments = Comment::query()
            ->where('board_id', $board->id)
            ->where('card_id', $card)
            ->with('user:id,name')
            ->orderBy('id')
            ->limit(500)
            ->get();

        return response()->json(['data' => $comments->map(fn (Comment $c) => $this->present($c))->values()]);
    }

    public function store(Request $request, Board $board, string $card, BoardEvents $events, ActivityLog $log): JsonResponse
    {
        Gate::authorize('comment', $board);
        $title = $this->ensureCardOnBoard($board, $card);

        $data = $request->validate(['body' => ['required', 'string', 'max:5000']]);
        $body = trim($data['body']);
        if ($body === '') {
            abort(422, 'Write something first.');
        }

        $comment = DB::transaction(function () use ($board, $card, $body, $request, $events, $log, $title) {
            $comment = Comment::create([
                'board_id' => $board->id,
                'card_id' => $card,
                'user_id' => $request->user()->id,
                'body' => $body,
            ]);
            $log->record($board, $request->user(), 'comment.added', $card, [
                'card_title' => Str::limit($title, 120),
                'excerpt' => Str::limit($body, 120),
            ]);
            $events->commentsChanged($board->id, $card);

            return $comment;
        });

        return response()->json(['data' => $this->present($comment->load('user:id,name'))], 201);
    }

    public function destroy(Request $request, Board $board, Comment $comment, BoardEvents $events): Response
    {
        // The policy also checks the comment belongs to this board, so ids cannot be probed across boards.
        Gate::authorize('deleteComment', [$board, $comment]);

        DB::transaction(function () use ($comment, $board, $events) {
            $comment->delete();
            $events->commentsChanged($board->id, $comment->card_id);
        });

        return response()->noContent();
    }

    /** Cards live in the CRDT; the projection tells us which ids exist on this board. */
    private function ensureCardOnBoard(Board $board, string $card): string
    {
        if (! Str::isUuid($card)) {
            abort(404);
        }

        $title = DB::table('board_cards')->where('board_id', $board->id)->where('id', $card)->value('title');

        return $title ?? abort(404, 'Card not found. If you just created it, try again in a moment.');
    }

    /**
     * @return array<string, mixed>
     */
    private function present(Comment $comment): array
    {
        return [
            'id' => $comment->id,
            'card_id' => $comment->card_id,
            'body' => $comment->body,
            'user' => $comment->user ? ['id' => $comment->user->id, 'name' => $comment->user->name] : null,
            'created_at' => $comment->created_at?->toIso8601String(),
        ];
    }
}
