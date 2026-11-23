<?php

namespace App\Enums;

enum BoardRole: string
{
    case Admin = 'admin';
    case Editor = 'editor';
    case Viewer = 'viewer';

    public function rank(): int
    {
        return match ($this) {
            self::Admin => 3,
            self::Editor => 2,
            self::Viewer => 1,
        };
    }

    public function atLeast(self $other): bool
    {
        return $this->rank() >= $other->rank();
    }

    public static function highest(?self ...$roles): ?self
    {
        $best = null;
        foreach ($roles as $role) {
            if ($role !== null && ($best === null || $role->rank() > $best->rank())) {
                $best = $role;
            }
        }

        return $best;
    }
}
