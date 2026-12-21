import { Flag } from 'lucide-react';
import React, { useState } from 'react';
import { Button } from '../../components/bui';
import type { Question } from '../../types';
import { ErrataReportDialog } from './ErrataReportDialog';

export interface ErrataReportButtonProps {
  courseId: string;
  question: Question;
  onRequireAuth?: () => void;
  onSubmitted?: () => void;
  onOpenMyReports?: () => void;
  className?: string;
}

export const ErrataReportButton: React.FC<ErrataReportButtonProps> = ({
  courseId,
  question,
  onRequireAuth,
  onSubmitted,
  onOpenMyReports,
  className,
}) => {
  const [open, setOpen] = useState(false);

  return (
    <>
      <Button
        variant="ghost"
        size="xs"
        onClick={() => setOpen(true)}
        title="反馈本题答案、题干或解析错误"
        className={className ? `gap-1 ${className}` : 'gap-1'}
      >
        <Flag aria-hidden="true" className="size-3.5" />
        <span>报错</span>
      </Button>

      <ErrataReportDialog
        open={open}
        onClose={() => setOpen(false)}
        courseId={courseId}
        question={question}
        onRequireAuth={onRequireAuth}
        onSubmitted={onSubmitted}
        onOpenMyReports={onOpenMyReports}
      />
    </>
  );
};
