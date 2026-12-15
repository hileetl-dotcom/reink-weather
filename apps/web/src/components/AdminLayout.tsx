import CloudQueueIcon from '@mui/icons-material/CloudQueue';
import EventNoteIcon from '@mui/icons-material/EventNote';
import LocationOnIcon from '@mui/icons-material/LocationOn';
import MenuIcon from '@mui/icons-material/Menu';
import RefreshIcon from '@mui/icons-material/Refresh';
import TabletMacIcon from '@mui/icons-material/TabletMac';
import TuneIcon from '@mui/icons-material/Tune';
import WbSunnyIcon from '@mui/icons-material/WbSunny';
import AppBar from '@mui/material/AppBar';
import Box from '@mui/material/Box';
import Chip from '@mui/material/Chip';
import Divider from '@mui/material/Divider';
import Drawer from '@mui/material/Drawer';
import IconButton from '@mui/material/IconButton';
import List from '@mui/material/List';
import ListItem from '@mui/material/ListItem';
import ListItemButton from '@mui/material/ListItemButton';
import ListItemIcon from '@mui/material/ListItemIcon';
import ListItemText from '@mui/material/ListItemText';
import Stack from '@mui/material/Stack';
import Toolbar from '@mui/material/Toolbar';
import Tooltip from '@mui/material/Tooltip';
import Typography from '@mui/material/Typography';
import type { HealthResponse } from '@weather/shared';
import { useState, type ReactNode } from 'react';

export type NavSection = 'dashboard' | 'locations' | 'schedule' | 'providers' | 'eink';

export type HealthState =
  | { kind: 'loading' }
  | { kind: 'connected'; data: HealthResponse }
  | { kind: 'error'; message: string };

export interface AdminLayoutProps {
  activeSection: NavSection;
  onSelectSection: (section: NavSection) => void;
  health: HealthState;
  counts: {
    defaultLocations: number;
    scheduleEvents: number;
    enabledProviders: number;
    totalProviders: number;
    einkDevices?: number;
  };
  busy: boolean;
  onReloadAll: () => void;
  children: ReactNode;
}

const DRAWER_WIDTH = 252;

const NAV_ITEMS: Array<{
  id: NavSection;
  label: string;
  subtitle: string;
  icon: ReactNode;
}> = [
  {
    id: 'dashboard',
    label: '綜合預報',
    subtitle: '摘要與分時明細',
    icon: <WbSunnyIcon fontSize="small" />,
  },
  {
    id: 'locations',
    label: '預設地區',
    subtitle: '縣市與鄉鎮排序',
    icon: <LocationOnIcon fontSize="small" />,
  },
  {
    id: 'schedule',
    label: '日曆行程',
    subtitle: '行程優先地區解析',
    icon: <EventNoteIcon fontSize="small" />,
  },
  {
    id: 'providers',
    label: '氣象來源',
    subtitle: '開關、頻率與權重',
    icon: <TuneIcon fontSize="small" />,
  },
  {
    id: 'eink',
    label: '電子紙裝置',
    subtitle: '多品牌控制與預覽',
    icon: <TabletMacIcon fontSize="small" />,
  },
];

export function AdminLayout({
  activeSection,
  onSelectSection,
  health,
  counts,
  busy,
  onReloadAll,
  children,
}: AdminLayoutProps) {
  const [mobileOpen, setMobileOpen] = useState(false);

  const currentNav = NAV_ITEMS.find((item) => item.id === activeSection) ?? NAV_ITEMS[0]!;

  const getBadgeText = (id: NavSection): string | null => {
    switch (id) {
      case 'locations':
        return String(counts.defaultLocations);
      case 'schedule':
        return String(counts.scheduleEvents);
      case 'providers':
        return `${counts.enabledProviders}/${counts.totalProviders}`;
      case 'eink':
        return counts.einkDevices !== undefined ? String(counts.einkDevices) : null;
      default:
        return null;
    }
  };

  const drawerContent = (
    <Box sx={{ display: 'flex', flexDirection: 'column', height: '100%' }}>
      <Toolbar sx={{ px: 2.25, gap: 1.25 }}>
        <Box
          sx={{
            width: 36,
            height: 36,
            borderRadius: 2,
            bgcolor: 'primary.main',
            color: 'primary.contrastText',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            flexShrink: 0,
          }}
        >
          <CloudQueueIcon fontSize="small" />
        </Box>
        <Box sx={{ minWidth: 0 }}>
          <Typography variant="subtitle1" noWrap sx={{ lineHeight: 1.2 }}>
            天氣綜合預報
          </Typography>
          <Typography variant="caption" color="text.secondary" noWrap sx={{ display: 'block' }}>
            API-first 後台管理
          </Typography>
        </Box>
      </Toolbar>

      <Divider />

      <List sx={{ px: 1.25, py: 1.5, flex: 1 }}>
        {NAV_ITEMS.map((item) => {
          const selected = activeSection === item.id;
          const badge = getBadgeText(item.id);
          return (
            <ListItem key={item.id} disablePadding sx={{ mb: 0.5 }}>
              <ListItemButton
                selected={selected}
                onClick={() => {
                  onSelectSection(item.id);
                  setMobileOpen(false);
                }}
                sx={{
                  borderRadius: 2,
                  py: 1,
                  '&.Mui-selected': {
                    bgcolor: 'rgba(2, 132, 199, 0.1)',
                    color: 'primary.dark',
                    '&:hover': {
                      bgcolor: 'rgba(2, 132, 199, 0.15)',
                    },
                    '& .MuiListItemIcon-root': {
                      color: 'primary.main',
                    },
                  },
                }}
              >
                <ListItemIcon sx={{ minWidth: 36 }}>{item.icon}</ListItemIcon>
                <ListItemText
                  primary={item.label}
                  secondary={item.subtitle}
                  slotProps={{
                    primary: { variant: 'body2', sx: { fontWeight: selected ? 700 : 600 } },
                    secondary: { variant: 'caption' },
                  }}
                />
                {badge !== null && (
                  <Chip
                    label={badge}
                    size="small"
                    color={selected ? 'primary' : 'default'}
                    variant={selected ? 'filled' : 'outlined'}
                    sx={{ height: 22, fontSize: '0.72rem' }}
                  />
                )}
              </ListItemButton>
            </ListItem>
          );
        })}
      </List>

      <Divider />
      <Box sx={{ p: 2 }}>
        <Typography variant="caption" color="text.secondary" sx={{ display: 'block' }}>
          台灣 22 縣市 × 368 鄉鎮市區
        </Typography>
        <Typography variant="caption" color="text.secondary" sx={{ display: 'block' }}>
          行程優先 × 多來源綜合評估
        </Typography>
      </Box>
    </Box>
  );

  return (
    <Box sx={{ display: 'flex', minHeight: '100vh', bgcolor: 'background.default' }}>
      <AppBar
        position="fixed"
        elevation={0}
        color="inherit"
        sx={{
          width: { md: `calc(100% - ${DRAWER_WIDTH}px)` },
          ml: { md: `${DRAWER_WIDTH}px` },
          bgcolor: 'background.paper',
          borderBottom: '1px solid',
          borderColor: 'divider',
        }}
      >
        <Toolbar sx={{ gap: 1.5 }}>
          <IconButton
            color="inherit"
            aria-label="開啟導覽選單"
            edge="start"
            onClick={() => setMobileOpen((prev) => !prev)}
            sx={{ display: { md: 'none' } }}
          >
            <MenuIcon />
          </IconButton>

          <Box sx={{ flex: 1, minWidth: 0 }}>
            <Typography variant="h6" noWrap>
              {currentNav.label}
            </Typography>
          </Box>

          <Stack direction="row" spacing={1} sx={{ alignItems: 'center' }}>
            {health.kind === 'loading' && (
              <Chip label="API 檢查中…" size="small" variant="outlined" />
            )}
            {health.kind === 'connected' && (
              <Tooltip title={`服務：${health.data.service}｜時間：${health.data.timestamp}`}>
                <Chip
                  label="API 連線正常"
                  size="small"
                  color="success"
                  variant="outlined"
                />
              </Tooltip>
            )}
            {health.kind === 'error' && (
              <Tooltip title={health.message}>
                <Chip label="API 異常" size="small" color="error" />
              </Tooltip>
            )}

            <Tooltip title="重新載入所有資料">
              <span>
                <IconButton
                  aria-label="重新載入所有資料"
                  onClick={onReloadAll}
                  disabled={busy}
                  size="small"
                >
                  <RefreshIcon fontSize="small" />
                </IconButton>
              </span>
            </Tooltip>
          </Stack>
        </Toolbar>
      </AppBar>

      <Box
        component="nav"
        aria-label="後台導覽選單"
        sx={{ width: { md: DRAWER_WIDTH }, flexShrink: { md: 0 } }}
      >
        <Drawer
          variant="temporary"
          open={mobileOpen}
          onClose={() => setMobileOpen(false)}
          ModalProps={{ keepMounted: true }}
          sx={{
            display: { xs: 'block', md: 'none' },
            '& .MuiDrawer-paper': { boxSizing: 'border-box', width: DRAWER_WIDTH },
          }}
        >
          {drawerContent}
        </Drawer>

        <Drawer
          variant="permanent"
          open
          sx={{
            display: { xs: 'none', md: 'block' },
            '& .MuiDrawer-paper': { boxSizing: 'border-box', width: DRAWER_WIDTH },
          }}
        >
          {drawerContent}
        </Drawer>
      </Box>

      <Box
        component="main"
        sx={{
          flexGrow: 1,
          width: { md: `calc(100% - ${DRAWER_WIDTH}px)` },
          minWidth: 0,
        }}
      >
        <Toolbar />
        <Box sx={{ p: { xs: 2, sm: 3 }, maxWidth: 1280, mx: 'auto' }}>{children}</Box>
      </Box>
    </Box>
  );
}
