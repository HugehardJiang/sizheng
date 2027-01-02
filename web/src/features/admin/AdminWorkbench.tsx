import { BarChart3, KeyRound, MessageSquare, Shield, Users, Wrench } from 'lucide-react';
import React, { useState } from 'react';
import {
  Badge,
  Dialog,
  FloatingButtonGroup,
  type FloatingButtonItem,
  InlineAlert,
} from '../../components/bui';
import type { CourseConfig } from '../../courses';
import type { CourseId, Question } from '../../types';
import { useAuth } from '../auth/AuthContext';
import type { SeasonalTheme } from '../seasonal';
import { AdminCommentsTab } from './AdminCommentsTab';
import { AdminErrataTab } from './AdminErrataTab';
import { AdminOverviewTab } from './AdminOverviewTab';
import { AdminUsersTab } from './AdminUsersTab';
import { AdminVaultTab } from './AdminVaultTab';

export interface AdminWorkbenchProps {
  open: boolean;
  onClose: () => void;
  courses?: readonly CourseConfig[];
  getQuestionById?: (courseId: CourseId, questionId: string) => Question | undefined;
  onPatchesChanged?: (courseId: CourseId) => void | Promise<void>;
  seasonalTheme?: SeasonalTheme;
  onSeasonalThemeChanged?: (theme: SeasonalTheme) => void;
}

type AdminTabId = 'overview' | 'errata' | 'comments' | 'vault' | 'users';

const ADMIN_TABS: FloatingButtonItem[] = [
  { id: 'overview', title: '数据概览', icon: BarChart3 },
  { id: 'errata', title: '错题纠错与热补丁', icon: Wrench },
  { id: 'comments', title: '评论审核', icon: MessageSquare },
  { id: 'vault', title: '冲刺口令管理', icon: KeyRound },
  { id: 'users', title: '用户与配置', icon: Users },
];

export const AdminWorkbench: React.FC<AdminWorkbenchProps> = ({
  open,
  onClose,
  getQuestionById,
  onPatchesChanged,
  seasonalTheme,
  onSeasonalThemeChanged,
}) => {
  const { user, isAdmin } = useAuth();
  const [activeTab, setActiveTab] = useState<AdminTabId>('overview');
  const [commentInitialFilter, setCommentInitialFilter] = useState<'pending' | 'reported' | undefined>(
    undefined,
  );
  const [errataFocusKey, setErrataFocusKey] = useState<string | null>(null);

  const handleJumpToTab = (tab: 'errata' | 'comments' | 'vault' | 'users', subFilter?: string) => {
    if (tab === 'comments' && (subFilter === 'reported' || subFilter === 'pending')) {
      setCommentInitialFilter(subFilter);
    }
    setActiveTab(tab);
  };

  return (
    <Dialog
      open={open}
      onClose={onClose}
      size="xl"
      className="max-w-5xl"
      title={
        <span className="flex items-center gap-2">
          <Shield aria-hidden="true" className="size-4 text-zinc-700 dark:text-zinc-300" />
          <span>思政备考通 · 管理工作台</span>
          <Badge variant="outline" size="sm">
            Admin
          </Badge>
        </span>
      }
      description={
        user
          ? `当前管理员：${user.displayName || user.username} (@${user.username}) · 所有变更毫秒级生效`
          : undefined
      }
    >
      <div className="space-y-3.5 p-2.5 sm:space-y-4 sm:p-5">
        {!isAdmin ? (
          <InlineAlert
            tone="danger"
            title="无管理权限"
            description="仅管理员账号可访问工作台。如需赋权，请在服务器终端运行 sizheng user role <username> admin。"
          />
        ) : (
          <>
            <div className="flex max-w-full justify-start">
              <FloatingButtonGroup
                items={ADMIN_TABS}
                value={activeTab}
                onChange={(id) => {
                  setCommentInitialFilter(undefined);
                  setActiveTab(id as AdminTabId);
                }}
                label="管理工作台模块"
              />
            </div>

            <div className="min-h-[420px]">
              {activeTab === 'overview' && <AdminOverviewTab onJumpToTab={handleJumpToTab} />}
              {activeTab === 'errata' && (
                <AdminErrataTab
                  getQuestionById={getQuestionById}
                  onPatchesChanged={onPatchesChanged}
                  focusKey={errataFocusKey}
                  onFocusConsumed={() => setErrataFocusKey(null)}
                />
              )}
              {activeTab === 'comments' && (
                <AdminCommentsTab
                  key={commentInitialFilter ?? 'default'}
                  initialStatusFilter={commentInitialFilter}
                  getQuestionById={getQuestionById}
                  onJumpToErrata={(cid, qid) => {
                    setErrataFocusKey(`${cid}::${qid}`);
                    setActiveTab('errata');
                  }}
                />
              )}
              {activeTab === 'vault' && <AdminVaultTab />}
              {activeTab === 'users' && (
                <AdminUsersTab
                  currentSeasonalTheme={seasonalTheme}
                  onSeasonalThemeChanged={onSeasonalThemeChanged}
                />
              )}
            </div>
          </>
        )}
      </div>
    </Dialog>
  );
};

export default AdminWorkbench;
