import { Box, Typography } from "@mui/material";
import { ReactNode } from "react";
import PageContainer from "../../component/Pages/PageContainer.tsx";
import PageHeader from "../../component/Pages/PageHeader.tsx";

export interface PlaceholderPageProps {
  title: string;
  description?: string;
  children?: ReactNode;
}

/**
 * A placeholder admin page built on top of Cloudreve's own layout primitives
 * (`PageContainer` + `PageHeader`) so it inherits the forked theme, radius and
 * typography. Concrete routes wrap this with their own title/description.
 */
const PlaceholderPage = ({ title, description, children }: PlaceholderPageProps) => {
  return (
    <PageContainer sx={{ px: { xs: 2, sm: 4 } }}>
      <PageHeader title={title} skipChangingDocumentTitle={false} />
      <Box>
        {description && (
          <Typography variant="body1" color="text.secondary">
            {description}
          </Typography>
        )}
        {children}
      </Box>
    </PageContainer>
  );
};

export default PlaceholderPage;
