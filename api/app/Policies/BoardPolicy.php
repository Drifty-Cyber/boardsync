<?php

namespace App\Policies;

use App\Enums\BoardRole;
use App\Models\Board;
use App\Models\Comment;
use App\Models\User;
use Illuminate\Auth\Access\Response;

/**
 * Boards you cannot see do not exist as far as you can tell (404); people on
 * the board get 403 when their role is not enough.
 */
class BoardPolicy
{
    public function view(User $user, Board $board): Response
    {
        return $this->decide($board->roleFor($user), BoardRole::Viewer);
    }

    /** Lists and cards; enforced for sockets by the real-time server via the ticket role. */
    public function edit(User $user, Board $board): Response
    {
        return $this->decide($board->roleFor($user), BoardRole::Editor);
    }

    public function comment(User $user, Board $board): Response
    {
        return $this->decide($board->roleFor($user), BoardRole::Editor);
    }

    /** Rename, visibility, members, delete. */
    public function manage(User $user, Board $board): Response
    {
        return $this->decide($board->roleFor($user), BoardRole::Admin);
    }

    public function deleteComment(User $user, Board $board, Comment $comment): Response
    {
        $role = $board->roleFor($user);
        if ($role === null || $comment->board_id !== $board->id) {
            return Response::denyAsNotFound();
        }

        $own = $comment->user_id === $user->id && $role->atLeast(BoardRole::Editor);

        return $own || $role === BoardRole::Admin ? Response::allow() : Response::deny();
    }

    private function decide(?BoardRole $role, BoardRole $needed): Response
    {
        if ($role === null) {
            return Response::denyAsNotFound();
        }

        return $role->atLeast($needed) ? Response::allow() : Response::deny();
    }
}
