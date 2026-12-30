import { Alert, Button, Card, Descriptions, Drawer, Select, Table, Tooltip } from 'antd';
import type { ColumnsType } from 'antd/es/table';
import { useState } from 'react';
import { getFeedbackList } from '@/api/feedback';
import { PageHeader } from '@/components/PageHeader';
import { StatusTag, type StatusTone } from '@/components/StatusTag';
import { useTableQuery } from '@/hooks/useTableQuery';
import { queryKeys } from '@/queryKeys';
import { fmtTime } from '@/utils/format';
import type { FeedbackCategory, FeedbackItem, FeedbackStatus } from '@/api/types';
import styles from './feedback.module.css';

interface FeedbackFilters {
  status: FeedbackStatus | 'all';
  category: FeedbackCategory | 'all';
}

const DEFAULT_FILTERS: FeedbackFilters = {
  status: 'all',
  category: 'all',
};

const CATEGORY_LABELS: Record<FeedbackCategory, string> = {
  feature: '功能建议',
  bug: '问题反馈',
  performance: '性能',
  ui: '界面',
  other: '其它',
};

const CATEGORY_TONES: Record<FeedbackCategory, StatusTone> = {
  feature: 'blue',
  bug: 'red',
  performance: 'amber',
  ui: 'brand',
  other: 'gray',
};

const STATUS_LABELS: Record<FeedbackStatus, string> = {
  open: '待处理',
  in_progress: '处理中',
  resolved: '已解决',
  closed: '已关闭',
};

const STATUS_TONES: Record<FeedbackStatus, StatusTone> = {
  open: 'amber',
  in_progress: 'blue',
  resolved: 'green',
  closed: 'gray',
};

const STATUS_OPTIONS: { value: FeedbackStatus | 'all'; label: string }[] = [
  { value: 'all', label: '状态：全部' },
  { value: 'open', label: '待处理' },
  { value: 'in_progress', label: '处理中' },
  { value: 'resolved', label: '已解决' },
  { value: 'closed', label: '已关闭' },
];

const CATEGORY_OPTIONS: { value: FeedbackCategory | 'all'; label: string }[] = [
  { value: 'all', label: '分类：全部' },
  { value: 'feature', label: '功能建议' },
  { value: 'bug', label: '问题反馈' },
  { value: 'performance', label: '性能' },
  { value: 'ui', label: '界面' },
  { value: 'other', label: '其它' },
];

function categoryLabel(category: FeedbackCategory): string {
  return CATEGORY_LABELS[category] ?? category;
}

function categoryTone(category: FeedbackCategory): StatusTone {
  return CATEGORY_TONES[category] ?? 'gray';
}

function statusLabel(status: FeedbackStatus): string {
  return STATUS_LABELS[status] ?? status;
}

function statusTone(status: FeedbackStatus): StatusTone {
  return STATUS_TONES[status] ?? 'gray';
}

function platformVersionText(item: FeedbackItem): string {
  const parts = [item.platform, item.appVersion].filter(
    (value): value is string => typeof value === 'string' && value !== ''
  );
  return parts.length ? parts.join(' · ') : '—';
}

/** 提交人展示：邮箱优先，其次昵称，再回落到 userId；用户注销后全部为空 */
function submitterOf(item: FeedbackItem): { primary: string; secondary: string | null } {
  const primary = item.userEmail || item.userNickname || item.userId || '';
  if (!primary) return { primary: '匿名 / 已注销', secondary: null };
  let secondary: string | null = null;
  if (item.userEmail && item.userNickname) secondary = item.userNickname;
  else if (item.userId && item.userId !== primary) secondary = item.userId;
  return { primary, secondary };
}

/** 反馈工单只读列表：服务端分页 + status/category 筛选 + 详情抽屉（含同步错误） */
export default function FeedbackPage() {
  const [detail, setDetail] = useState<FeedbackItem | null>(null);

  const { tableProps, filters, setFilters, isError, data, refetch } = useTableQuery<
    FeedbackItem,
    FeedbackFilters
  >({
    buildKey: (params) => queryKeys.feedback(params),
    fetcher: (params) => getFeedbackList(params),
    defaultFilters: DEFAULT_FILTERS,
    defaultPageSize: 20,
  });

  const total = data?.total ?? 0;
  const hasFilter = filters.status !== 'all' || filters.category !== 'all';
  const emptyText = isError
    ? '加载失败，请点击「重试」'
    : hasFilter
      ? '没有符合筛选条件的反馈工单'
      : '暂无反馈工单';

  const columns: ColumnsType<FeedbackItem> = [
    {
      title: '创建时间',
      dataIndex: 'createdAt',
      width: 140,
      render: (value: string) => <span className={styles.mono}>{fmtTime(value)}</span>,
    },
    {
      title: '标题',
      dataIndex: 'title',
      width: 280,
      render: (_: string, record) => (
        <div className={styles.titleCell}>
          <span className={styles.titleText}>{record.title}</span>
          <StatusTag tone={categoryTone(record.category)} dot={false}>
            {categoryLabel(record.category)}
          </StatusTag>
        </div>
      ),
    },
    {
      title: '平台 / 版本',
      dataIndex: 'platform',
      width: 140,
      render: (_: string | null, record) => (
        <span className={styles.muted}>{platformVersionText(record)}</span>
      ),
    },
    {
      title: '提交人',
      dataIndex: 'userEmail',
      width: 200,
      render: (_: string | null, record) => {
        const submitter = submitterOf(record);
        return (
          <div>
            <div>{submitter.primary}</div>
            {submitter.secondary ? (
              <div className={styles.muted}>{submitter.secondary}</div>
            ) : null}
          </div>
        );
      },
    },
    {
      title: '状态',
      dataIndex: 'status',
      width: 96,
      render: (value: FeedbackStatus) => (
        <StatusTag tone={statusTone(value)}>{statusLabel(value)}</StatusTag>
      ),
    },
    {
      title: '邮件状态',
      dataIndex: 'emailSent',
      width: 104,
      render: (_: boolean, record) => (
        <Tooltip
          title={
            record.emailSent ? '邮件已发送' : record.emailError || '邮件未发送（无错误信息）'
          }
        >
          <span>
            <StatusTag tone={record.emailSent ? 'green' : 'red'}>
              {record.emailSent ? '已发送' : '未发送'}
            </StatusTag>
          </span>
        </Tooltip>
      ),
    },
    {
      title: 'GitHub Issue',
      dataIndex: 'githubIssueUrl',
      width: 150,
      render: (_: string | null, record) => {
        if (record.githubIssueUrl) {
          const label = record.githubIssueNumber
            ? `#${record.githubIssueNumber}`
            : '查看 Issue';
          return (
            <a href={record.githubIssueUrl} target="_blank" rel="noopener noreferrer">
              {label}
            </a>
          );
        }
        const reason =
          record.githubSyncError ||
          (record.githubIssueNumber
            ? `Issue #${record.githubIssueNumber}（缺少链接）`
            : '尚未同步到 GitHub Issue');
        return (
          <Tooltip title={reason}>
            <span className={styles.muted}>未同步</span>
          </Tooltip>
        );
      },
    },
    {
      title: '操作',
      dataIndex: 'id',
      width: 84,
      render: (_: string, record) => (
        <span onClick={(e) => e.stopPropagation()}>
          <Button size="small" onClick={() => setDetail(record)}>
            详情
          </Button>
        </span>
      ),
    },
  ];

  return (
    <>
      <PageHeader
        title="用户反馈"
        description="应用内反馈工单（只读）· 按状态/分类筛选 · 展示邮件投递与 GitHub Issue 同步结果"
      />

      {isError ? (
        <Alert
          type="error"
          showIcon
          message="反馈列表加载失败"
          description="请检查网络连接或稍后重试。"
          action={
            <Button size="small" onClick={() => void refetch()}>
              重试
            </Button>
          }
          style={{ marginBottom: 12 }}
        />
      ) : null}

      <Card styles={{ body: { padding: 0 } }}>
        <div className={styles.filterBar}>
          <Select<FeedbackStatus | 'all'>
            style={{ width: 140 }}
            value={filters.status}
            onChange={(value) => setFilters({ status: value })}
            options={STATUS_OPTIONS}
          />
          <Select<FeedbackCategory | 'all'>
            style={{ width: 150 }}
            value={filters.category}
            onChange={(value) => setFilters({ category: value })}
            options={CATEGORY_OPTIONS}
          />
          {hasFilter ? (
            <Button onClick={() => setFilters({ status: 'all', category: 'all' })}>
              重置筛选
            </Button>
          ) : null}
          <span className={styles.filterHint}>
            共 {total.toLocaleString('zh-CN')} 条反馈工单
          </span>
        </div>

        <Table<FeedbackItem>
          size="middle"
          columns={columns}
          {...tableProps}
          rowKey="id"
          locale={{ emptyText }}
          scroll={{ x: 1180 }}
          onRow={(record) => ({
            onClick: (e) => {
              const target = e.target as HTMLElement;
              if (target.closest('button') || target.closest('a')) return;
              setDetail(record);
            },
            style: { cursor: 'pointer' },
          })}
        />
      </Card>

      <Drawer
        title="反馈工单详情"
        width={580}
        open={detail !== null}
        onClose={() => setDetail(null)}
      >
        {detail ? (
          <Descriptions
            size="small"
            column={1}
            bordered
            labelStyle={{ width: 100, whiteSpace: 'nowrap' }}
            items={[
              {
                key: 'id',
                label: '工单 ID',
                children: <span className={styles.mono}>{detail.id}</span>,
              },
              {
                key: 'title',
                label: '标题',
                children: <span className={styles.strong}>{detail.title}</span>,
              },
              {
                key: 'category',
                label: '分类',
                children: (
                  <StatusTag tone={categoryTone(detail.category)} dot={false}>
                    {categoryLabel(detail.category)}
                  </StatusTag>
                ),
              },
              {
                key: 'status',
                label: '状态',
                children: (
                  <StatusTag tone={statusTone(detail.status)}>
                    {statusLabel(detail.status)}
                  </StatusTag>
                ),
              },
              {
                key: 'createdAt',
                label: '创建时间',
                children: <span className={styles.mono}>{fmtTime(detail.createdAt)}</span>,
              },
              {
                key: 'submitter',
                label: '提交人',
                children: (
                  <div>
                    <div>{detail.userNickname || '—'}</div>
                    <div className={styles.muted}>{detail.userEmail || '未绑定邮箱'}</div>
                    <div className={styles.mono}>{detail.userId || '—'}</div>
                  </div>
                ),
              },
              {
                key: 'contact',
                label: '联系方式',
                children: detail.contact || '未填写',
              },
              {
                key: 'client',
                label: '平台 / 版本',
                children: platformVersionText(detail),
              },
              {
                key: 'content',
                label: '反馈内容',
                children: <div className={styles.content}>{detail.content}</div>,
              },
              {
                key: 'email',
                label: '邮件状态',
                children: (
                  <div>
                    <StatusTag tone={detail.emailSent ? 'green' : 'red'}>
                      {detail.emailSent ? '已发送' : '未发送'}
                    </StatusTag>
                    {!detail.emailSent && detail.emailError ? (
                      <div className={styles.errorText}>失败原因：{detail.emailError}</div>
                    ) : null}
                  </div>
                ),
              },
              {
                key: 'github',
                label: 'GitHub Issue',
                children: (
                  <div>
                    {detail.githubIssueUrl ? (
                      <a
                        href={detail.githubIssueUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                      >
                        {detail.githubIssueNumber
                          ? `#${detail.githubIssueNumber}`
                          : detail.githubIssueUrl}
                      </a>
                    ) : (
                      <span className={styles.muted}>未同步</span>
                    )}
                    {detail.githubSyncError ? (
                      <div className={styles.errorText}>
                        同步失败：{detail.githubSyncError}
                      </div>
                    ) : null}
                    {detail.githubSyncedAt ? (
                      <div className={styles.muted}>
                        同步时间：{fmtTime(detail.githubSyncedAt)}
                      </div>
                    ) : null}
                  </div>
                ),
              },
            ]}
          />
        ) : null}
      </Drawer>
    </>
  );
}
